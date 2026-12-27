/**
 * 上演の状態 (#1213)。開始・差し替え・暗転・終了の順序だけを受け持ち、DOM には触れない。
 *
 * 守る約束 (ADR 0081 の追記):
 *
 * - 開始と差し替えは、直前の確認が通り、次を動かす所につながってから映す。どちらかが駄目なら
 *   今の映像を続ける (#835)
 * - 暗転と終了はその場で効く。API の応答を待たず、段階にも依らない
 * - 終了や次の開始の後に届いた応答では、何も始めない
 */

import type {
  Answer,
  CastWork,
  Program,
  Refusal,
  RefusalKind,
} from "./cast-api";

/** 映せたか、断られた種類。`dropped` は、待つ間に別の操作に替わった。 */
export type StartResult = "shown" | "dropped" | RefusalKind;

/** 直前の確認。`from` は、出された版を映すコレクション (#1437)。 */
type Request = (
  id: string,
  signal: AbortSignal,
  from: string | null
) => Promise<Answer<Program>>;

export interface PerformanceState {
  /** 映している作品。 */
  readonly playing: CastWork | null;
  /** 映している版。 */
  readonly revision: string | null;
  /** 映している作品の出どころのコレクション。1 つだけ選んで映したなら null。 */
  readonly from: string | null;
  /** 開始の直前の確認をしている作品の ID。 */
  readonly starting: string | null;
  readonly black: boolean;
  /** 最後に断られた理由。次の操作で消える。 */
  readonly refusal: Refusal | null;
}

/** 映像を出す側 (主の窓と出力窓)。 */
export interface PerformanceStage {
  /** 次の作品を動かす所を用意する。用意できなければ、その理由。 */
  prepare(
    program: Program,
    signal: AbortSignal,
    from: string | null
  ): Promise<Refusal | null>;
  show(program: Program): void;
  /**
   * 映している作品の中身だけを入れ替える (#1422)。黒を挟まない。作品が応えなくて入れ替えられ
   * なければ false。
   */
  update(program: Program): boolean;
  black(on: boolean): void;
  /** 映している作品を捨てて黒にする。出力窓は開いたまま。 */
  clear(): void;
  end(): void;
}

export class Performance {
  readonly #request: Request;
  readonly #stage: PerformanceStage;
  readonly #onChange: (state: PerformanceState) => void;
  #state: PerformanceState = {
    playing: null,
    revision: null,
    from: null,
    starting: null,
    black: false,
    refusal: null,
  };
  /** 保存した変更を取りに行っている。開始の確認とは別に走り、上演が替われば捨てる。 */
  #refreshing: AbortController | null = null;
  #pending: AbortController | null = null;

  constructor(
    request: Request,
    stage: PerformanceStage,
    onChange: (state: PerformanceState) => void
  ) {
    this.#request = request;
    this.#stage = stage;
    this.#onChange = onChange;
  }

  get state(): PerformanceState {
    return this.#state;
  }

  /** 上演を始める。上演中なら差し替える。黒にしている間に差し替えても、黒のまま。 */
  async start(id: string, from: string | null = null): Promise<StartResult> {
    this.#pending?.abort();
    const pending = new AbortController();
    this.#pending = pending;
    this.#update({ starting: id, refusal: null });

    const answer = await this.#request(id, pending.signal, from);
    // 待っている間に終わったか、次の作品が選ばれた。
    if (pending.signal.aborted) return "dropped";
    const refusal = answer.ok
      ? await this.#stage.prepare(answer.value, pending.signal, from)
      : answer.refusal;
    if (pending.signal.aborted) return "dropped";
    this.#pending = null;
    if (refusal !== null) this.#update({ starting: null, refusal });
    if (!answer.ok) return answer.refusal.kind;
    if (refusal !== null) return refusal.kind;
    this.#refreshing?.abort();
    this.#stage.show(answer.value);
    this.#update({
      starting: null,
      playing: answer.value.work,
      revision: answer.value.revision,
      from,
    });
    return "shown";
  }

  /**
   * 映している作品を最新の版にする (#1422 / ADR 0119 決定 7)。同じ版なら何もしない。黒にしている
   * 間も入れ替える。断られたら今の映像を続け、投げる (呼ぶ側が次の機会にやり直す)。
   */
  async refresh(): Promise<void> {
    const { playing, from } = this.#state;
    if (playing === null) return;
    this.#refreshing?.abort();
    const refreshing = new AbortController();
    this.#refreshing = refreshing;

    const answer = await this.#request(playing.id, refreshing.signal, from);
    if (refreshing.signal.aborted) return;
    if (!answer.ok) {
      this.#update({ refusal: answer.refusal });
      throw new Error(answer.refusal.message);
    }
    const { work, revision } = answer.value;
    if (revision === this.#state.revision) return;
    if (this.#stage.update(answer.value)) {
      this.#update({ playing: work, revision, refusal: null });
    } else if (this.#state.starting === null) {
      await this.start(playing.id, from);
    }
  }

  /**
   * 映している作品を、まだ映してよいか確かめる (#1443)。だめだと分かったら止めて、その作品を返す。
   * 通信できないなど、作品について分からない答えでは止めない。
   */
  async verify(
    ask: (id: string, from: string | null) => Promise<Answer<unknown>>
  ): Promise<CastWork | null> {
    const { playing, from } = this.#state;
    if (playing === null) return null;
    const answer = await ask(playing.id, from);
    if (answer.ok || answer.refusal.kind !== "work") return null;
    // 待つ間に替わったか、いま替えるところ。替わらなければ、次の確認で止める。
    if (this.#state.playing !== playing || this.#state.starting !== null)
      return null;
    this.#refreshing?.abort();
    this.#stage.clear();
    this.#update({ playing: null, revision: null, from: null });
    return playing;
  }

  setBlack(black: boolean): void {
    if (black === this.#state.black) return;
    this.#stage.black(black);
    this.#update({ black });
  }

  end(): void {
    this.#pending?.abort();
    this.#pending = null;
    this.#refreshing?.abort();
    this.#stage.end();
    this.#update({
      playing: null,
      revision: null,
      from: null,
      starting: null,
      black: false,
      refusal: null,
    });
  }

  #update(change: Partial<PerformanceState>): void {
    this.#state = { ...this.#state, ...change };
    this.#onChange(this.#state);
  }
}
