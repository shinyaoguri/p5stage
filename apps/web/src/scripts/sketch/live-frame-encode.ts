/**
 * 撮った PNG を、作業中だけの画像 (#919 / ADR 0144) の大きさと形式に直す。
 *
 * 実行環境が返すのは長辺 1200px までの PNG (`PreviewHost.capture`)。タイルに出すだけなので
 * 長辺 480px の JPEG に縮める — 教室で一斉に引くときの転送量が桁で変わる。JPEG は透けを持て
 * ないので、透けたところは作品の下の地 (作品ページと同じ) ではなく白で埋める。
 */

import { thumbnailSize } from "@p5stage/shared";

import {
  LIVE_FRAME_EDGE,
  LIVE_FRAME_MIME,
  LIVE_FRAME_QUALITY,
} from "../../lib/live/live-frame";

export async function encodeLiveFrame(image: Blob): Promise<Blob | null> {
  const bitmap = await createImageBitmap(image).catch(() => null);
  if (bitmap === null) return null;
  try {
    const size = thumbnailSize(bitmap.width, bitmap.height, LIVE_FRAME_EDGE);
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
      canvas.toBlob(resolve, LIVE_FRAME_MIME, LIVE_FRAME_QUALITY)
    );
  } finally {
    bitmap.close();
  }
}
