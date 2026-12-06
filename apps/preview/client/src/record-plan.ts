/**
 * 動くサムネイルの撮り方の匙加減 (#268 / ADR 0042)。DOM に触れない純ロジック。
 *
 * 撮影そのもの (`record.ts`) は `MediaRecorder` と canvas が要り単体テストに載らないので、
 * 「どの形式で・どの大きさで撮るか」をここに出して固定する。
 */

import { MAX_MOTION_EDGE, thumbnailSize } from "@p5stage/shared";

/**
 * 試す形式の順。**MP4 を先に** — 再生できる環境がいちばん広い (iOS の古い Safari も
 * 含む)。録れなければ WebM (Firefox・古い Chrome)。
 */
const CANDIDATES = [
  "video/mp4;codecs=avc1",
  "video/mp4",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

/** 録れる形式を選ぶ。どれも録れなければ null。 */
export function pickRecorderType(
  isTypeSupported: (type: string) => boolean
): string | null {
  for (const type of CANDIDATES) {
    if (isTypeSupported(type)) return type;
  }
  return null;
}

/**
 * 撮る大きさ。長辺を {@link MAX_MOTION_EDGE} に収め、**両辺を偶数にする**
 * (H.264 は奇数の寸法を受けないエンコーダがある)。描けない大きさなら null。
 */
export function recordingSize(
  width: number,
  height: number
): { readonly width: number; readonly height: number } | null {
  const size = thumbnailSize(width, height, MAX_MOTION_EDGE);
  if (size === null) return null;
  const even = (value: number): number => Math.max(2, value - (value % 2));
  return { width: even(size.width), height: even(size.height) };
}
