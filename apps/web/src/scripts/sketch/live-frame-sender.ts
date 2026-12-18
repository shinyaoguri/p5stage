/**
 * 作業中だけの画像を撮って送る (#919 / ADR 0144)。
 *
 * 撮り方 (保存できた版と動いている中身が同じときだけ・間隔より細かく撮らず最後の保存は撮る・
 * 少し待ってから撮る・止めたら送らない・失敗は黙って捨てる) は、編集の回ごとの静止画と共通の
 * `frame-sender.ts` にある。ここは送り先と間隔を決めるだけ。
 *
 * カメラの映像が写っていても区別せず撮る (ADR 0156 決定 6 — 見せる相手が所属者に限られ、
 * 作業が終われば消える)。撮るかどうかは在席の側 (`live-frame-control.ts`) が決める。
 */

import {
  LIVE_FRAME_CAPTURE_INTERVAL_MS,
  LIVE_FRAME_MIME,
  liveFramePath,
  MAX_LIVE_FRAME_BYTES,
} from "../../lib/live/live-frame";

import {
  FRAME_RETRY_LIMIT,
  FRAME_SETTLE_MS,
  FrameSender,
  type FrameOffer,
  type FrameSenderOptions,
} from "./frame-sender";

/** 動き始めてから撮るまでの待ち。 */
export const LIVE_FRAME_SETTLE_MS = FRAME_SETTLE_MS;

/** 回線・混雑で送れなかったときに、同じ中身を撮り直して送る回数の上限。 */
export const LIVE_FRAME_RETRY_LIMIT = FRAME_RETRY_LIMIT;

/** 撮る対象。`files` は保存できた版の中身で、いま動いているものと同じ。 */
export type LiveFrameOffer = FrameOffer;

export type LiveFrameSenderOptions = FrameSenderOptions;

export class LiveFrameSender extends FrameSender {
  constructor(options: LiveFrameSenderOptions) {
    super(options, {
      intervalMs: LIVE_FRAME_CAPTURE_INTERVAL_MS,
      mime: LIVE_FRAME_MIME,
      maxBytes: MAX_LIVE_FRAME_BYTES,
      path: (offer) =>
        `${liveFramePath(offer.sketchId)}?${new URLSearchParams({ rev: offer.revision }).toString()}`,
    });
  }
}
