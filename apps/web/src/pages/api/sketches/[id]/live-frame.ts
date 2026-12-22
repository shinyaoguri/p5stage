/**
 * 作業中だけの画像の受け取りと配信 (#919 / ADR 0144)。
 *
 * 登録サムネイルの受け口 (`thumbnail.ts`) とは別で、置き場も台帳も共有しない。
 *
 * - `POST ?rev=<版>`: 作者のエディタが、保存できた版の実行結果を撮って送る。書くのは作品の
 *   Durable Object (`SketchChannel.putLiveFrame`) — 作者が撮るのを止めているかを知っていて、止めた・
 *   終わったときの削除と順番を守れるのがそこだけのため
 * - `GET`: 結び付いたスタジオの所属者にだけ今の 1 枚を返す。**要求のたびに**セッション・作業の回・
 *   凍結・結び付きを D1 で確かめ、断る理由はどれも同じ 404 にする
 *
 * 応答はどれも共有キャッシュにもブラウザのキャッシュにも残さない (`private, no-store`)。配信ホスト
 * (`/t/`) からは出さない — あちらは URL を知っていれば誰でも読める。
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
import {
  isLiveFrameRejection,
  LIVE_FRAME_MIME,
  liveFrameMeta,
  liveFrameSession,
  MAX_LIVE_FRAME_BYTES,
  planLiveFrameUpload,
  seesLiveFrame,
} from "../../../../lib/live/live-frame";
import { checkLiveFrameRateLimit } from "../../../../lib/live/live-frame-rate-limit";
import { readLiveFrame } from "../../../../lib/live/live-frame-store";
import { liveAccess, liveUnavailable } from "../../../../lib/live/release";
import { isSketchId } from "../../../../lib/sketches/id";
import { getSketch } from "../../../../lib/sketches/store";
import { studioTieFor } from "../../../../lib/studios/live-tie";

export const prerender = false;

/** 見つからない。見せてよい相手でない・作業が終わった・画像が無い、のどれでもこれを返す。 */
function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const GET: APIRoute = async ({ request, params }) => {
  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  // 画像を見るのはスタジオの所属者だけなので、視聴とスタジオの閲覧の両方が要る (#1182)。
  if (!liveAccess(request, auth.session).studioView) return notFound();

  const id = params.id ?? "";
  const sketch = isSketchId(id) ? await getSketch(env.DB, id) : null;
  if (sketch === null) return notFound();

  const session = liveFrameSession(sketch);
  if (session === null) return notFound();
  const tie = await studioTieFor(env.DB, sketch, auth.session.user.id);
  if (!seesLiveFrame(session, tie)) return notFound();

  const frame = await readLiveFrame(env.CONTENT, sketch, now);
  if (frame === null) return notFound();
  return new Response(frame.body, {
    headers: {
      "Content-Type": LIVE_FRAME_MIME,
      "Content-Length": String(frame.size),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      // ほかのサイト・実行オリジンの作品が `<img>` で埋め込んで読めないようにする。
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
};

export const POST: APIRoute = async ({ request, params, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;
  if (!liveAccess(request, auth.session).studioBroadcast) {
    return liveUnavailable();
  }

  const limited = await checkLiveFrameRateLimit(
    env.LIVE_FRAME_RATE_LIMITER,
    userId
  );
  if (limited !== null) return limited;

  const id = params.id ?? "";
  const sketch = isSketchId(id) ? await getSketch(env.DB, id) : null;
  if (sketch === null) {
    return jsonError(404, "not_found", "作品が見つかりません");
  }
  const plan = planLiveFrameUpload(
    sketch,
    userId,
    await studioTieFor(env.DB, sketch, userId),
    url.searchParams.get("rev")
  );
  if (isLiveFrameRejection(plan)) {
    return jsonError(plan.status, plan.code, plan.message);
  }

  if (request.headers.get("Content-Type") !== LIVE_FRAME_MIME) {
    return jsonError(415, "unsupported_type", "JPEG で送ってください");
  }
  const bytes = await readBodyLimited(request, MAX_LIVE_FRAME_BYTES);
  if (bytes === null) {
    return jsonError(413, "too_large", "画像が大きすぎます");
  }
  if (bytes.byteLength === 0) {
    return jsonError(400, "empty", "画像が空です");
  }
  if (!matchesDeclaredType(LIVE_FRAME_MIME, bytes)) {
    return jsonError(400, "invalid_image", "JPEG として読めません");
  }

  const channel = env.SKETCH_CHANNEL;
  const stored = await channel
    .get(channel.idFromName(sketch.id))
    .putLiveFrame(
      bytes,
      liveFrameMeta(sketch.currentRevision ?? "", plan, now)
    );
  // 確かめてから書くまでの間に止めた・終わった。送った側は何もしなくてよい。
  if (!stored) {
    return jsonError(
      409,
      "not_live",
      "この作品はいまスタジオに画像を見せていません"
    );
  }
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "private, no-store" },
  });
};
