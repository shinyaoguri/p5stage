/**
 * 保存できた版のサムネイルを撮って上げる (Phase 4-4 / ADR 0019)。
 *
 * 撮るのはエディタだけ。作品ページ (閲覧者側) は撮らない — 他人の実行結果が
 * 作者の作品の顔になる経路を作らないため。
 *
 * **失敗は黙って捨てる。** サムネイルは飾りで、撮れないスケッチ (canvas を作らない・
 * 外部画像で汚れた canvas) は普通にある。編集の邪魔になる知らせを出す価値が無い。
 */

import {
  formatThumbnailLayout,
  MAX_THUMBNAIL_BYTES,
  THUMBNAIL_MIME,
  type SketchFiles,
} from "@p5stage/shared";

import type { CapturedThumbnail } from "../preview-host";

export interface ThumbnailUploaderOptions {
  /**
   * 今出ている描画を撮る。撮れなければ null (`PreviewHost.capture`)。
   *
   * `files` はその保存が送った中身。最後に実行した中身と違えば撮らない (#334)。
   */
  capture(files: SketchFiles): Promise<CapturedThumbnail | null>;
  /** 差し替えられる送信関数 (テスト用)。既定は `fetch`。 */
  send?: typeof fetch;
}

export class ThumbnailUploader {
  readonly #capture: ThumbnailUploaderOptions["capture"];
  readonly #send: typeof fetch;
  /** 上げ終わった版。同じ版を撮り直しても中身は変わらない。 */
  #done: string | null = null;
  /** 撮影から送信までが終わっていない版。二重に走らせない。 */
  #busy = false;

  constructor(options: ThumbnailUploaderOptions) {
    this.#capture = options.capture;
    this.#send = options.send ?? ((...args) => fetch(...args));
  }

  /**
   * その版のサムネイルを撮って上げる。
   *
   * 呼ぶのは保存が着地した瞬間。`files` はその保存が送った中身 (`SaveState.savedFiles`)。
   * 画面に出ているのは最後に実行した中身で、**実行した後に書き換えて実行せずに
   * 保存すると、保存された中身とは違う** (#334)。その場合は撮影の処理が撮らずに null を
   * 返すので、ここでは撮れなかったときと同じく何もしない (次に実行 → 保存で撮れる)。
   *
   * その版のサムネイルが置けている (今置いた・既に置いてあった) なら true。動く
   * サムネイル (`MotionUploader`) はこれを見てから撮る — 静止画が撮れない作品は動画も撮れない。
   */
  async onSaved(
    sketchId: string,
    revision: string,
    files: SketchFiles
  ): Promise<boolean> {
    if (this.#done === revision) return true;
    if (this.#busy) return false;
    this.#busy = true;
    try {
      const captured = await this.#capture(files);
      // 撮れなかった。次の保存でまた試すので、`#done` は進めない。
      if (captured === null) return false;
      const { image, layout } = captured;
      if (image.size === 0 || image.size > MAX_THUMBNAIL_BYTES) return false;

      const query = new URLSearchParams({ rev: revision });
      // 撮ったときの見え方 (ADR 0040)。測れなかったときは付けない — 画像だけでも
      // 受け取りは成り立つ (一覧のホバー再生がカードの大きさのまま動かすだけ)。
      if (layout !== null) query.set("layout", formatThumbnailLayout(layout));

      const response = await this.#send(
        `/api/sketches/${encodeURIComponent(sketchId)}/thumbnail?${query.toString()}`,
        {
          method: "POST",
          headers: { "Content-Type": THUMBNAIL_MIME },
          body: image,
        }
      );
      // 断られた理由は追わない。版が進んでいた (409) なら次の保存が撮り直す。
      if (!response.ok) return false;
      this.#done = revision;
      return true;
    } catch {
      // 回線が切れていても編集は続く。次の保存で撮り直せばよい。
      return false;
    } finally {
      this.#busy = false;
    }
  }
}
