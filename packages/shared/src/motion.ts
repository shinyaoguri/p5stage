/**
 * 動くサムネイル (数秒の動画) の共通定義 (#268 / ADR 0042、撮り方は ADR 0134)。
 *
 * 静止画 (`thumbnails.ts`) と同じく、撮るのは実行環境 (preview)、受け取って置くのは
 * 本体 (web)、URL を組み立てるのは一覧のカード — 3 つの場所が同じ形式・同じ上限・
 * 同じ URL の作法を見るので、ここに集める。
 */

import { parseThumbnailId, THUMBNAIL_ROUTE_PREFIX } from "./thumbnails";

/**
 * 受け付ける形式。**MP4 を先に試し、録れなければ WebM**。
 *
 * 1 つに絞らないのは、録れる形式がブラウザで違うため — Firefox は MP4 を録れず、
 * Chrome も古い版は WebM しか録れない。再生側は MP4 がほぼどこでも
 * 再生でき、WebM も現行の主要ブラウザなら再生できる。再生できない環境ではカードの
 * poster (静止画) が残るだけ。
 */
export const MOTION_MIMES = ["video/mp4", "video/webm"] as const;

export type MotionMime = (typeof MOTION_MIMES)[number];

/** 形式ごとの拡張子。配信の URL と R2 のキーに使う。 */
const EXTENSIONS: Readonly<Record<MotionMime, string>> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/** 受け付ける形式か (パラメータを落とした MIME で見る)。 */
export function isMotionMime(value: unknown): value is MotionMime {
  return (
    typeof value === "string" &&
    (MOTION_MIMES as readonly string[]).includes(value)
  );
}

/** MIME からパラメータ (`;codecs=...`) を落とし、小文字にする。 */
export function baseMime(value: string): string {
  return (value.split(";")[0] ?? "").trim().toLowerCase();
}

/** 形式の拡張子。 */
export function motionExtension(mime: MotionMime): string {
  return EXTENSIONS[mime];
}

/** 拡張子から形式を引く。知らない拡張子なら null。 */
export function motionMimeForExtension(extension: string): MotionMime | null {
  for (const mime of MOTION_MIMES) {
    if (EXTENSIONS[mime] === extension) return mime;
  }
  return null;
}

/**
 * 受け取る上限 (バイト)。
 *
 * 撮る側が長辺 {@link MAX_MOTION_EDGE}・{@link MOTION_DURATION_MS}・
 * {@link MOTION_BITS_PER_SECOND} で録るので、通常は 200〜400KB に収まる。
 * 上限は静止画と同じく**送り手を信用しないため**にある。
 */
export const MAX_MOTION_BYTES = 1024 * 1024;

/**
 * 縮小後の長辺 (px)。
 *
 * 一覧のカードは 16〜25rem 程度で、高精細な画面 (2 倍) でも足りる大きさ。
 * OGP に使う静止画 (1200px) とは用途が違うので、上限を別に持つ。
 */
export const MAX_MOTION_EDGE = 480;

/**
 * 撮る長さ (ミリ秒)。ループして見せるので、短くても動きは伝わる。
 *
 * 作者が撮影モードの長押しで撮る長さでもある (#891 / ADR 0134)。長押しが決まった瞬間から
 * この長さを撮る (押している長さで止める形はランナーとのやりとりを増やすので採らない)。
 * ランナー (`record.ts`) と本体の待ち時間 (`preview-host.ts`) はこの値から決まる。
 */
export const MOTION_DURATION_MS = 2000;

/** 撮るときのコマ数 (毎秒)。 */
export const MOTION_FRAME_RATE = 30;

/** エンコードのビットレートの目安。実際の大きさはブラウザのエンコーダ次第。 */
export const MOTION_BITS_PER_SECOND = 1_000_000;

/** 台帳と URL で使う、識別子と形式の組。 */
export interface MotionRef {
  /**
   * サムネイルの識別子 (`<revision>~<撮影の印>` — ADR 0134。古い動画は `<revision>` だけ)。
   * 名前は版だけを持っていた頃のもの。版の部分は `parseThumbnailId` で取り出す。
   */
  readonly revision: string;
  readonly mime: MotionMime;
}

/**
 * 台帳の 1 列 (`sketches.motion_thumbnail`) に書く形 (`<識別子>.<拡張子>`)。
 *
 * 版と形式を 2 列に分けないのは、2 つが常に一緒に有るか無いかだからで、1 列なら
 * 「一部だけ NULL」が起こらない (ADR 0040 の見え方と同じ理由)。形は配信の URL の
 * ファイル名そのもの。
 */
export function formatMotionRef(ref: MotionRef): string {
  return `${ref.revision}.${motionExtension(ref.mime)}`;
}

/** {@link formatMotionRef} の逆。形が違えば null。 */
export function parseMotionRef(value: unknown): MotionRef | null {
  if (typeof value !== "string") return null;
  const dot = value.lastIndexOf(".");
  if (dot < 0) return null;
  const revision = value.slice(0, dot);
  const mime = motionMimeForExtension(value.slice(dot + 1));
  if (mime === null || parseThumbnailId(revision) === null) return null;
  return { revision, mime };
}

/**
 * 動くサムネイルの配信パス。静止画 (`thumbnailPath`) の兄弟で、鍵は同じ
 * **(作品, 識別子)** — 書いた動画は二度と変わらず、無効化が要らない (ADR 0019 / #445 / ADR 0134)。
 */
export function motionPath(sketchId: string, ref: MotionRef): string {
  return `${THUMBNAIL_ROUTE_PREFIX}${sketchId}/${formatMotionRef(ref)}`;
}
