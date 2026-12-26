/**
 * 動き (動くサムネイル — #268 / ADR 0042、登録式は ADR 0134) を上げる。
 *
 * 静止画 (`ThumbnailUploader`) と同じく、上げる道は 2 つ。
 *
 * - **最初の 1 本の自動** (`onSaved`)。公開作品で動画がまだ無いときだけ、最初の静止画が
 *   置けた保存の着地で撮る (`?auto=1`)。失敗は黙って捨てる。動画を出すのは一覧のカードで、
 *   一覧に並ぶのは公開作品だけなので、限定公開の作品のために裏で撮らない。カメラを使った
 *   実行の動画は送らない (`autoThumbnailAllowed` — #1047)
 * - **作者の登録** (`register`)。撮影モードの長押しで撮った動きで今の 1 本を差し替える。
 *   公開範囲を問わない (カードで動かすのは今どおり公開作品だけ)。失敗は理由を返す
 *
 * 保存のたびに撮っていた頃の間引き (10 分に 1 回) は、自動が最初の 1 本だけになったので
 * 要らなくなった。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import { MAX_MOTION_BYTES, type SketchFiles } from "@p5stage/shared";

import type { CapturedMotion } from "../preview-host";
import {
  autoThumbnailAllowed,
  rejectionMessage,
  type ThumbnailUploadResult,
} from "./thumbnail-uploader";

const t = savingMessages(pageLocale());

export interface MotionUploaderOptions {
  /**
   * 今出ている実行を撮る。撮れなければ null (`PreviewHost.record`)。
   *
   * `files` はその保存が送った中身。最後に実行した中身と違えば撮らない (#334)。
   */
  record(files: SketchFiles): Promise<CapturedMotion | null>;
  /** 差し替えられる送信関数 (テスト用)。既定は `fetch`。 */
  send?: typeof fetch;
}

export class MotionUploader {
  readonly #record: MotionUploaderOptions["record"];
  readonly #send: typeof fetch;
  /** 今の 1 本があるか。 */
  #present = false;
  /** 自動の撮影から送信までが終わっていない。二重に走らせない。 */
  #busy = false;

  constructor(options: MotionUploaderOptions) {
    this.#record = options.record;
    this.#send = options.send ?? ((...args) => fetch(...args));
  }

  /** 今の 1 本があるか。 */
  get present(): boolean {
    return this.#present;
  }

  /** 作品を開いた・切り替えた。その作品に動画があるかを受け取る。 */
  setPresent(present: boolean): void {
    this.#present = present;
  }

  /**
   * 公開作品で動画がまだ無ければ、その版の動きを撮って上げる (最初の 1 本の自動)。
   * 撮らなかった・撮れなかったなら false。
   *
   * 呼ぶのは最初の静止画が置けた後 (`ThumbnailUploader.onSaved` が true)。`files` はその
   * 保存が送った中身で、静止画と同じく最後に実行した中身と違えば撮影の処理が撮らない
   * (#334)。撮影の途中で再実行されたらランナーが打ち切る。静止画の後にカメラを使い始めた
   * 実行もあるので、使った入力は動画の答えで見直す (#1047)。
   */
  async onSaved(
    sketchId: string,
    revision: string,
    files: SketchFiles,
    isPublic: boolean
  ): Promise<boolean> {
    if (!isPublic || this.#present || this.#busy) return false;

    this.#busy = true;
    try {
      const captured = await this.#record(files);
      // 撮れなかった。最初の 1 枚は置けたので、動きは作者が撮影モードで撮る。
      if (captured === null) return false;
      if (!autoThumbnailAllowed(captured.media)) return false;
      const result = await this.#upload(
        sketchId,
        revision,
        captured.video,
        true
      );
      return result.ok;
    } catch {
      // 回線が切れていても編集は続く。
      return false;
    } finally {
      this.#busy = false;
    }
  }

  /** 撮影モードの長押しで撮った動きを、その版の動くサムネイルとして登録する。 */
  async register(
    sketchId: string,
    revision: string,
    video: Blob
  ): Promise<ThumbnailUploadResult> {
    try {
      return await this.#upload(sketchId, revision, video, false);
    } catch {
      return { ok: false, message: t.motionOffline };
    }
  }

  async #upload(
    sketchId: string,
    revision: string,
    video: Blob,
    auto: boolean
  ): Promise<ThumbnailUploadResult> {
    if (video.size === 0 || video.size > MAX_MOTION_BYTES) {
      return { ok: false, message: t.motionTooLarge };
    }

    const query = new URLSearchParams({ rev: revision });
    if (auto) query.set("auto", "1");
    const response = await this.#send(
      `/api/sketches/${encodeURIComponent(sketchId)}/motion?${query.toString()}`,
      {
        method: "POST",
        headers: { "Content-Type": video.type },
        body: video,
      }
    );
    if (!response.ok) {
      return {
        ok: false,
        message: await rejectionMessage(response, t.motionFailed),
      };
    }
    const body = (await response.json().catch(() => null)) as {
      motion?: unknown;
    } | null;
    // 自動の 1 本の前に動画ができていた (`kept`) ときは識別子が無い。どちらも今の 1 本がある。
    this.#present = true;
    return {
      ok: true,
      thumbnail: typeof body?.motion === "string" ? body.motion : "",
      stored: response.status === 201,
    };
  }
}
