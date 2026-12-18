/**
 * 撮った PNG を、送る大きさと形式 (JPEG) に直す。
 *
 * 実行環境が返すのは長辺 1200px までの PNG (`PreviewHost.capture`)。作業中だけの画像 (#919 /
 * ADR 0144) はタイルに出すだけなので長辺 480px に、編集の回ごとの静止画 (#1042) はタイムラプスで
 * 大きく出しうるので長辺 640px に縮める — 教室で一斉に引くときの転送量が桁で変わる。JPEG は
 * 透けを持てないので、透けたところは作品の下の地 (作品ページと同じ) ではなく白で埋める。
 */

import { thumbnailSize } from "@p5stage/shared";

import {
  LIVE_FRAME_EDGE,
  LIVE_FRAME_MIME,
  LIVE_FRAME_QUALITY,
} from "../../lib/live/live-frame";
import {
  STILL_EDGE,
  STILL_MIME,
  STILL_QUALITY,
} from "../../lib/sketches/stills";

/** 直し方。 */
interface FrameEncoding {
  /** 縮小後の長辺 (px)。 */
  readonly edge: number;
  readonly mime: string;
  /** `canvas.toBlob` の画質。 */
  readonly quality: number;
}

async function encodeFrame(
  image: Blob,
  encoding: FrameEncoding
): Promise<Blob | null> {
  const bitmap = await createImageBitmap(image).catch(() => null);
  if (bitmap === null) return null;
  try {
    const size = thumbnailSize(bitmap.width, bitmap.height, encoding.edge);
    if (size === null) return null;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (context === null) return null;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return await new Promise((resolve) =>
      canvas.toBlob(resolve, encoding.mime, encoding.quality)
    );
  } finally {
    bitmap.close();
  }
}

/** 作業中だけの画像 (#919) に直す。 */
export function encodeLiveFrame(image: Blob): Promise<Blob | null> {
  return encodeFrame(image, {
    edge: LIVE_FRAME_EDGE,
    mime: LIVE_FRAME_MIME,
    quality: LIVE_FRAME_QUALITY,
  });
}

/** 編集の回ごとの静止画 (#1042) に直す。 */
export function encodeStill(image: Blob): Promise<Blob | null> {
  return encodeFrame(image, {
    edge: STILL_EDGE,
    mime: STILL_MIME,
    quality: STILL_QUALITY,
  });
}
