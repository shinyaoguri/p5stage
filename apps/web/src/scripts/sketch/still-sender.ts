/**
 * 編集の回ごとの静止画を撮って送る (#447 の段 2 / #1042 / ADR 0156 決定 5・6)。
 *
 * タイムラプスの素材。作者のエディタが保存の着地 (と、保存できた版をそのまま動かし直したとき) に
 * 撮って送り、受け取った側が回ごとに 12 枚まで間引く (`stills-store.ts`)。撮り方は作業中だけの
 * 画像と共通 (`frame-sender.ts`) で、違うのは次のとおり。
 *
 * - **スタジオに見せているかに依らず撮る。** 作品の過程はいずれ作品ページで見せる (段 3)
 * - **カメラかマイクを使った実行の分は送らない** (決定 6 の既定)。撮った文書が使った入力は
 *   ランナーが撮影の答えに載せる。載せない古いランナー (プロトコルの版 11 まで) では分からない
 *   ので、やはり送らない。作品ごとに「カメラの映像も残す」を選べるようにするのは別の段
 * - 同じ版はこのタブで二度送らない (動かし直しても同じ版の画像は置き場で上書きになるだけ)
 */

import type { CaptureMedia } from "@p5stage/shared";

import {
  MAX_STILL_BYTES,
  STILL_CAPTURE_INTERVAL_MS,
  STILL_MIME,
  stillsPath,
} from "../../lib/sketches/stills";

import {
  FrameSender,
  type CapturedFrame,
  type FrameSenderOptions,
} from "./frame-sender";

/**
 * 撮れた画像をタイムラプスに残してよいか。撮った文書がカメラもマイクも使っていないと
 * 分かっているときだけ。
 */
export function stillAllowed(
  media: readonly CaptureMedia[] | null | undefined
): boolean {
  return Array.isArray(media) && media.length === 0;
}

export class StillSender extends FrameSender {
  constructor(options: FrameSenderOptions) {
    super(options, {
      intervalMs: STILL_CAPTURE_INTERVAL_MS,
      mime: STILL_MIME,
      maxBytes: MAX_STILL_BYTES,
      path: (offer) =>
        `${stillsPath(offer.sketchId)}?${new URLSearchParams({ rev: offer.revision }).toString()}`,
      accepts: (captured: CapturedFrame) => stillAllowed(captured.media),
      oncePerRevision: true,
    });
  }
}
