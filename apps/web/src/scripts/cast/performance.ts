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

import type { Answer, CastWork, Program, Refusal } from "./cast-api";

export interface PerformanceState {
  /** 映している作品。 */
  readonly playing: CastWork | null;
  /** 開始の直前の確認をしている作品の ID。 */
  readonly starting: string | null;
  readonly black: boolean;
  /** 最後に断られた理由。次の操作で消える。 */
  readonly refusal: Refusal | null;
}

/** 映像を出す側 (主の窓と出力窓)。 */
export interface PerformanceStage {
  /** 次の作品を動かす所を用意する。用意できなければ、その理由。 */
  prepare(program: Program, signal: AbortSignal): Promise<Refusal | null>;
  show(program: Program): void;
  black(on: boolean): void;
  end(): void;
}

export class Performance {
  readonly #request: (
    id: string,
    signal: AbortSignal
  ) => Promise<Answer<Program>>;
  readonly #stage: PerformanceStage;
  readonly #onChange: (state: PerformanceState) => void;
  #state: PerformanceState = {
    playing: null,
    starting: null,
    black: false,
    refusal: null,
  };
  #pending: AbortController | null = null;

  constructor(
    request: (id: string, signal: AbortSignal) => Promise<Answer<Program>>,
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
  async start(id: string): Promise<void> {
    this.#pending?.abort();
    const pending = new AbortController();
    this.#pending = pending;
    this.#update({ starting: id, refusal: null });

    const answer = await this.#request(id, pending.signal);
    // 待っている間に終わったか、次の作品が選ばれた。
    if (pending.signal.aborted) return;
    const refusal = answer.ok
      ? await this.#stage.prepare(answer.value, pending.signal)
      : answer.refusal;
    if (pending.signal.aborted) return;
    this.#pending = null;
    if (!answer.ok || refusal !== null) {
      this.#update({ starting: null, refusal });
      return;
    }
    this.#stage.show(answer.value);
    this.#update({ starting: null, playing: answer.value.work });
  }

  setBlack(black: boolean): void {
    if (black === this.#state.black) return;
    this.#stage.black(black);
    this.#update({ black });
  }

  end(): void {
    this.#pending?.abort();
    this.#pending = null;
    this.#stage.end();
    this.#update({
      playing: null,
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
