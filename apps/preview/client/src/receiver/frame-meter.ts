/** 描画の回数を数え、1 秒ごとに fps を返す (#1334)。 */

const INTERVAL_MS = 1000;

export class FrameMeter {
  #since: number | null = null;
  #frames = 0;

  /** 1 回描いた。`now` は描画の時刻 (ミリ秒)。1 秒たっていれば fps、まだなら null。 */
  tick(now: number): number | null {
    if (this.#since === null) {
      this.#since = now;
      return null;
    }
    this.#frames += 1;
    const elapsed = now - this.#since;
    if (elapsed < INTERVAL_MS) return null;
    const fps = Math.round((this.#frames * 1000) / elapsed);
    this.#since = now;
    this.#frames = 0;
    return fps;
  }
}
