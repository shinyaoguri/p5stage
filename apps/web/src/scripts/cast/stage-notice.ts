/**
 * 上演していることをステージのページに出し続ける (#1508 / ADR 1508)。いつ何を知らせるかだけを受け
 * 持ち、DOM には触れない。
 *
 * - 出すと選んでいて、映している間だけ知らせる。映すものが替われば、すぐ知らせ直す
 * - 送っている間に変わったら、答えを待ってから新しい方を送る。順が入れ替わって古い方が残らない
 * - 通信できなければ、次の間隔でやり直す。断られたら、出すのをやめる
 */

import type { Answer } from "./cast-api";

export interface Notice {
  readonly stage: string;
  readonly work: string;
  readonly mapping: string | null;
}

export class StageNotice {
  /** `null` は、`stage` に出しているものを下げる。 */
  readonly #send: (
    stage: string,
    notice: Notice | null
  ) => Promise<Answer<unknown>>;
  readonly #onRefused: (message: string) => void;
  #on = false;
  #current: Notice | null = null;
  /** ページに出ているはずのもの。 */
  #sent: Notice | null = null;
  #sending = false;
  /** 通信できなかった。次の間隔まで送らない。 */
  #waiting = false;

  constructor(
    send: (stage: string, notice: Notice | null) => Promise<Answer<unknown>>,
    onRefused: (message: string) => void
  ) {
    this.#send = send;
    this.#onRefused = onRefused;
  }

  get on(): boolean {
    return this.#on;
  }

  /** 出しているステージ。何も出していなければ null。 */
  get shownOn(): string | null {
    return this.#sent?.stage ?? null;
  }

  turn(on: boolean): void {
    this.#on = on;
    void this.#sync();
  }

  /** いま映しているもの。映していなければ null。 */
  set(current: Notice | null): void {
    this.#current = current;
    void this.#sync();
  }

  /** 出し続けるために、同じものを知らせ直す。 */
  beat(): void {
    void this.#sync(true);
  }

  async #sync(again = false): Promise<void> {
    if (this.#sending || (this.#waiting && !again)) return;
    const wanted = this.#on ? this.#current : null;
    const before = this.#sent;
    if (same(wanted, before) && !(again && wanted !== null)) return;
    const stage = wanted?.stage ?? before!.stage;
    this.#sending = true;
    // 届いたか分からなくても、下げるときに下げ損ねないよう、出したものとして扱う。
    this.#sent = wanted ?? before;
    const answer = await this.#send(stage, wanted);
    this.#sending = false;
    this.#waiting = !answer.ok && answer.refusal.kind === "offline";
    if (this.#waiting) return;
    if (answer.ok) this.#sent = wanted;
    else {
      this.#sent = null;
      if (this.#on && wanted !== null) {
        this.#on = false;
        this.#onRefused(answer.refusal.message);
      }
    }
    await this.#sync();
  }
}

const same = (a: Notice | null, b: Notice | null): boolean =>
  a?.stage === b?.stage && a?.work === b?.work && a?.mapping === b?.mapping;
