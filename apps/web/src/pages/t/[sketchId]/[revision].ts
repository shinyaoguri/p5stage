/**
 * サムネイルの配信 (Phase 4-4 / ADR 0019)。
 *
 * **本体とは別のホストからしか出さない** (middleware.ts)。中身は他者のコードが
 * 描いた画素なので、アセット (`/a/`) と同じ扱いにする — 本体のオリジンから
 * 利用者由来のバイト列を配らない (ADR 0014)。
 *
 * 台帳 (D1) は引かない。鍵が `(sketchId, 識別子)` で不変なので、R2 にあるかどうかが
 * そのまま答えになる。鍵は作品の ID で、Gist の ID は URL に出さない (#445)。作品ページ側が `thumbnail_revision` を見て URL を出すかどうかを
 * 決めており、ここは「あるものを配る」だけでよい。
 *
 * 識別子は版と撮影の印 (`<revision>~<印>` — ADR 0134)。印の無い古い `<revision>` も配る。
 *
 * 動くサムネイル (#268 / ADR 0042) も同じエンドポイントから配る (`<識別子>.mp4|.webm`)。
 * `<video>` は範囲を指定して取りに来る (Safari は 206 に答えない配信を再生しない) ので、
 * 範囲の要求に答える。
 */

import {
  parseMotionRef,
  parseThumbnailId,
  THUMBNAIL_MIME,
} from "@p5stage/shared";
import { env, waitUntil } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { IMMUTABLE_CACHE_CONTROL } from "../../../lib/assets/blob-store";
import { bodyResponse } from "../../../lib/http/range";
import { cachedFile } from "../../../lib/http/read-cache";
import { isSketchId } from "../../../lib/sketches/id";
import { motionKey, thumbnailKey } from "../../../lib/sketches/thumbnail";

export const prerender = false;

/** URL に付ける拡張子。SNS のカードは `Content-Type` を見ない実装があるため付ける。 */
const SUFFIX = ".png";

/**
 * 配信のヘッダ。アセット (`/a/`) と同じ作法で揃える。
 *
 * 中身は PNG と動画だけだが、`nosniff` と `Content-Security-Policy` は同じように
 * 重ねる。他者の中身を返すエンドポイントはどれも同じ守りにしておく方が、抜けに気付きやすい。
 */
function deliveryHeaders(contentType: string, etag: string): Headers {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": IMMUTABLE_CACHE_CONTROL,
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
  });
}

/** 見つからない。中身を返すエンドポイントなので理由は説明しない。 */
function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Access-Control-Allow-Origin": "*" },
  });
}

/** URL のファイル名から、R2 のキーと配る形式を引く。形が違えば null。 */
function resolveFile(
  sketchId: string,
  file: string
): { readonly key: string; readonly contentType: string } | null {
  if (file.endsWith(SUFFIX)) {
    const thumbnailId = file.slice(0, -SUFFIX.length);
    return parseThumbnailId(thumbnailId) !== null
      ? {
          key: thumbnailKey(sketchId, thumbnailId),
          contentType: THUMBNAIL_MIME,
        }
      : null;
  }
  // 識別子の形は `parseMotionRef` が確かめる (`parseThumbnailId` と同じ規則)。
  const ref = parseMotionRef(file);
  if (ref === null) return null;
  return { key: motionKey(sketchId, ref), contentType: ref.mime };
}

export const GET: APIRoute = async ({ request, params }) => {
  const sketchId = params.sketchId ?? "";
  // 形が違う値を R2 まで持って行かない。存在の確認ではなく足切り。
  if (!isSketchId(sketchId)) return notFound();
  const target = resolveFile(sketchId, params.revision ?? "");
  if (target === null) return notFound();

  return cachedFile(
    request,
    target.key,
    async () => {
      const object = await env.CONTENT.get(target.key, {
        // 範囲と条件付き GET は R2 に解釈させる (規則を 2 通り持たない)。
        range: request.headers,
        onlyIf: request.headers,
      });
      if (object === null) return notFound();

      const headers = deliveryHeaders(target.contentType, object.httpEtag);
      if (!("body" in object))
        return new Response(null, { status: 304, headers });

      return bodyResponse(request, object, headers);
    },
    waitUntil
  );
};
