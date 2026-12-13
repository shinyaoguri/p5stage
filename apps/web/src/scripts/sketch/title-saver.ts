/**
 * 作品の名前を正本へ書き戻す (#41 の 3)。
 *
 * 名前は常時編集できる入力欄なので、打鍵のたびに送ると 1 文字ずつ PATCH が飛ぶ。
 * 手が止まってから 1 度だけ送る。
 *
 * **保存済みの作品だけが対象**。まだ器が無い作品の名前は下書きにしか置き場が
 * なく、初回保存 (`SketchSaver.saveNow`) がその時点の名前を一緒に送る。
 *
 * 書き戻せたら、Gist の見出し (タイトルファイル) も新しい名前にする (#303 / ADR 0046)。
 * 中身の保存はコードを変えたときしか走らないので、名前だけを変えると古い見出しが
 * 残り続けるため。Gist の版が進むので、書いた後の版を `onRevision` で知らせる。
 *
 * 失敗しても投げない。名前が書き戻せないことは編集を止める理由にならないので、
 * 伝えるだけにして次の変更でまた試みる。中身の保存 (SketchSaver) と同じ方針。
 *
 * 送るのは一度に 1 件で、前の送信 (名前と見出し) が終わってから次を送る (#669)。
 * 並べて送ると後から打った名前が先に着き、途中の名前で上書きされうるため。
 */

/** 手が止まってから送るまで。 */
const SAVE_DELAY_MS = 800;

export interface TitleSaverOptions {
  /** 送れなかった。文言は利用者に見せる形にしてある。 */
  onError?(message: string): void;
  /**
   * Gist の見出しを書き換えて、Gist の版が進んだ。エディタは下書きの「どの版の上に
   * 書いたか」をこれへ進める (#168 — ライセンスの変更と同じ)。書いている間に別の作品へ
   * 移っていることがあるので、どの作品の版かも渡す。
   */
  onRevision?(
    sketchId: string,
    revision: string,
    committedAt: number | null
  ): void;
}

/** Gist の見出しを書き換えられなかったときの文言。名前そのものは変わっている。 */
export const GIST_TITLE_ERROR =
  "Gist の見出しを新しい名前にできませんでした。次の保存で揃います";

export class TitleSaver {
  readonly #onError: TitleSaverOptions["onError"];
  readonly #onRevision: TitleSaverOptions["onRevision"];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pending: { sketchId: string; title: string } | null = null;
  /** 最後に送れた名前。同じ値を送り直さないために持つ。 */
  #sent = new Map<string, string>();
  /** いま送っている名前と、その送信 (見出しの書き換えまで) が終わる時。 */
  #inFlight: { sketchId: string; title: string; done: Promise<void> } | null =
    null;

  constructor(options: TitleSaverOptions = {}) {
    this.#onError = options.onError;
    this.#onRevision = options.onRevision;
  }

  /**
   * 名前を書き戻す予約を入れる。
   *
   * 空白だけの名前は送らない。サーバ側は空を既定名へ倒すので (`normalizeTitle`)、
   * 打っている途中に一瞬空になっただけで名前が置き換わってしまう。
   *
   * 正本に載る (載りつつある) 名前へ戻したら、送信待ちの改名を取り消す (#669)。
   * 取り消さないと、画面は元の名前なのに途中の名前が後から送られる。比べる相手は、
   * 送っている最中ならその名前、そうでなければ最後に送れた名前。
   */
  schedule(sketchId: string, title: string): void {
    const trimmed = title.trim();
    if (trimmed === "") return;
    if (this.#settledTitle(sketchId) === trimmed) {
      if (this.#pending?.sketchId === sketchId) this.cancelScheduled();
      return;
    }

    this.#pending = { sketchId, title: trimmed };
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, SAVE_DELAY_MS);
  }

  /**
   * 「この名前は正本に載っている」ことを覚える。
   *
   * 開いた直後と初回保存の直後に呼ぶ。読んだ名前をそのまま送り返すリクエストを
   * 省くため。
   */
  markSent(sketchId: string, title: string): void {
    this.#sent.set(sketchId, title.trim());
  }

  /**
   * 予約を待たずに送る。
   *
   * 送っている最中なら、その送信が終わってから最新の予約を送る。待っている間に
   * 予約が取り消されたり、送れた名前と同じになったりしたら何も送らない。
   */
  async flush(): Promise<void> {
    this.#clearTimer();
    while (this.#inFlight !== null) await this.#inFlight.done;
    const pending = this.#pending;
    if (pending === null) return;
    this.#pending = null;
    if (this.#sent.get(pending.sketchId) === pending.title) return;

    const flight = { ...pending, done: Promise.resolve() };
    this.#inFlight = flight;
    flight.done = (async () => {
      try {
        await this.#send(pending);
      } finally {
        if (this.#inFlight === flight) this.#inFlight = null;
      }
    })();
    await flight.done;
  }

  #settledTitle(sketchId: string): string | undefined {
    if (this.#inFlight?.sketchId === sketchId) return this.#inFlight.title;
    return this.#sent.get(sketchId);
  }

  async #send(pending: { sketchId: string; title: string }): Promise<void> {
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(pending.sketchId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: pending.title }),
        }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          message?: string;
        };
        this.#onError?.(body.message ?? "名前を保存できませんでした");
        return;
      }
      this.#sent.set(pending.sketchId, pending.title);
    } catch {
      this.#onError?.("名前を保存できませんでした。接続を確認してください");
      return;
    }
    await this.writeGistTitle(pending.sketchId);
  }

  /**
   * Gist の見出しを D1 の今の名前に揃える (`POST .../gist-title`)。
   *
   * AI の関与の申告を変えたとき (#458 / ADR 0071) も、作品の情報のダイアログから呼ばれる。
   * 見出しのファイルに申告の 1 行も入るため。
   *
   * 名前は D1 から読ませる (本文で送らない)。続けて改名しても、最後に呼んだ分が最後の
   * 名前で書く。利用規約への同意が要ると断られたら黙る — 同意は次の保存が尋ね、
   * その保存が見出しも揃える。
   */
  async writeGistTitle(sketchId: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/gist-title`,
        { method: "POST" }
      );
    } catch {
      this.#onError?.(GIST_TITLE_ERROR);
      return;
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (body.error !== "terms_required") this.#onError?.(GIST_TITLE_ERROR);
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      revision?: unknown;
      committedAt?: unknown;
    } | null;
    if (typeof body?.revision === "string" && body.revision !== "") {
      // 版ができた時刻 (#778)。保存の応答と行き違ったとき、どちらが新しいかを比べる。
      const committedAt =
        typeof body.committedAt === "number" ? body.committedAt : null;
      this.#onRevision?.(sketchId, body.revision, committedAt);
    }
  }

  /** 予約を捨てる (ページを離れるときなど)。 */
  cancelScheduled(): void {
    this.#clearTimer();
    this.#pending = null;
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }
}
