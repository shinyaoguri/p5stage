/**
 * 編集の回ごとの静止画の受け取り (#447 の段 2 / #1040 / ADR 0156 決定 5)。
 *
 * `POST ?rev=<版>`: 作者のエディタが、保存できた版の実行結果を撮って送る。タイムラプスの素材で、
 * 作品の顔のサムネイル (`thumbnail.ts`) とも作業中だけの画像 (`live-frame.ts`) とも別に置く。
 * 置いた後、その版が入る編集の回が上限を超えていれば間引く (`stills-store.ts`)。
 *
 * 読むのは `sessions/index.ts` (並び) と `stills/[name].ts` (画像)。ここの応答は共有キャッシュにも
 * ブラウザのキャッシュにも残さない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { matchesDeclaredType } from "../../../../lib/assets/sniff";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { readBodyLimited } from "../../../../lib/http/body";
import { checkStillRateLimit } from "../../../../lib/live/live-frame-rate-limit";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  isStillRejection,
  MAX_STILL_BYTES,
  planStillUpload,
  STALE_STILL,
  STILL_MIME,
  type StillRejection,
} from "../../../../lib/sketches/stills";
import {
  addStill,
  findRevisionAt,
} from "../../../../lib/sketches/stills-store";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

function rejection(plan: StillRejection): Response {
  return jsonError(plan.status, plan.code, plan.message);
}

export const POST: APIRoute = async ({ request, params, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;

  const limited = await checkStillRateLimit(
    env.LIVE_FRAME_RATE_LIMITER,
    userId
  );
  if (limited !== null) return limited;

  const id = params.id ?? "";
  const sketch = isSketchId(id) ? await getSketch(env.DB, id) : null;
  if (sketch === null) {
    return jsonError(404, "not_found", "作品が見つかりません");
  }
  const revision = planStillUpload(sketch, userId, url.searchParams.get("rev"));
  if (isStillRejection(revision)) return rejection(revision);

  if (request.headers.get("Content-Type") !== STILL_MIME) {
    return jsonError(415, "unsupported_type", "JPEG で送ってください");
  }
  const bytes = await readBodyLimited(request, MAX_STILL_BYTES);
  if (bytes === null) {
    return jsonError(413, "too_large", "画像が大きすぎます");
  }
  if (bytes.byteLength === 0) {
    return jsonError(400, "empty", "画像が空です");
  }
  if (!matchesDeclaredType(STILL_MIME, bytes)) {
    return jsonError(400, "invalid_image", "JPEG として読めません");
  }

  // 今の版は台帳に載ってから配信の版になる (`seal-sql.ts`) ので、ふつうは必ずある。
  const revisionAt =
    sketch.gistId === null
      ? null
      : await findRevisionAt(env.DB, sketch.gistId, revision);
  if (revisionAt === null) return rejection(STALE_STILL);

  await addStill(
    env.DB,
    env.CONTENT,
    sketch.id,
    { revisionAt, revision },
    bytes
  );
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "private, no-store" },
  });
};
