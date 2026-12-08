/**
 * 保存できた版の動きを数秒撮って上げる (動くサムネイル — #268 / ADR 0042)。
 *
 * 静止画 (`ThumbnailUploader`) と同じく、撮るのはエディタだけで、**失敗は黙って捨てる**。
 * 違うのは撮る頻度で、次の 2 つで絞る。
 *
 * - **公開作品だけ**。動画を出すのは一覧のカードで、一覧に並ぶのは公開作品だけ
 * - **撮れてから {@link MOTION_INTERVAL_MS} は撮らない**。保存は再実行のたびに走るので
 *   (debounce 1.5 秒)、毎回撮ると 3 秒の撮影と数百 KB の送信が編集の裏で回り続ける
 */

import {
  MAX_MOTION_BYTES,
  MOTION_INTERVAL_MS,
  type SketchFiles,
} from "@p5stage/shared";

export interface MotionUploaderOptions {
  /**
   * 今出ている実行を撮る。撮れなければ null (`PreviewHost.record`)。
   *
   * `files` はその保存が送った中身。最後に実行した中身と違えば撮らない (#334)。
   */
  record(files: SketchFiles): Promise<Blob | null>;
  /** 差し替えられる送信関数 (テスト用)。既定は `fetch`。 */
  send?: typeof fetch;
  /** 差し替えられる時計 (テスト用)。 */
  now?: () => number;
}

export class MotionUploader {
  readonly #record: MotionUploaderOptions["record"];
  readonly #send: typeof fetch;
  readonly #now: () => number;
  /** 作品ごとに、最後に上げられた時刻。 */
  readonly #lastStored = new Map<string, number>();
  /** 撮影から送信までが終わっていない。二重に走らせない。 */
  #busy = false;

  constructor(options: MotionUploaderOptions) {
    this.#record = options.record;
    this.#send = options.send ?? ((...args) => fetch(...args));
    this.#now = options.now ?? (() => Date.now());
  }

  /**
   * その版の動きを撮って上げる。撮らなかった・撮れなかったなら false。
   *
   * 呼ぶのは静止画が置けた後 (`ThumbnailUploader.onSaved` が true)。`files` はその保存が
   * 送った中身で、静止画と同じく最後に実行した中身と違えば撮影の処理が撮らない (#334)。
   * 静止画を上げている間に別の中身を実行し直すことがあるので、撮る直前にもう一度比べる。
   * 撮影の途中で再実行されたらランナーが打ち切る。
   */
  async onSaved(
    sketchId: string,
    revision: string,
    files: SketchFiles,
    isPublic: boolean
  ): Promise<boolean> {
    if (!isPublic || this.#busy) return false;
    const last = this.#lastStored.get(sketchId);
    if (last !== undefined && this.#now() - last < MOTION_INTERVAL_MS) {
      return false;
    }

    this.#busy = true;
    try {
      const video = await this.#record(files);
      // 撮れなかった。次の保存でまた試す。
      if (video === null) return false;
      if (video.size === 0 || video.size > MAX_MOTION_BYTES) return false;

      const query = new URLSearchParams({ rev: revision });
      const response = await this.#send(
        `/api/sketches/${encodeURIComponent(sketchId)}/motion?${query.toString()}`,
        {
          method: "POST",
          headers: { "Content-Type": video.type },
          body: video,
        }
      );
      // 断られた理由は追わない。版が進んでいた (409) なら次の保存が撮り直す。
      if (!response.ok) return false;
      this.#lastStored.set(sketchId, this.#now());
      return true;
    } catch {
      // 回線が切れていても編集は続く。
      return false;
    } finally {
      this.#busy = false;
    }
  }
}
