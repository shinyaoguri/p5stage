/**
 * スタジオに出した行への感想 (#535 / ADR 0120)。
 *
 * - `GET` — 感想を古い順に (新しい 200 件)。`{ items, canWrite }`。処分中の感想は書いた本人に
 *   だけ返す
 * - `POST` — 本文 `{ body }` (プレーンテキスト 1〜1,000 文字)。作った感想を 201 で返す。
 *   書いた時点の作品の版を記録する。頻度の上限は `FEEDBACK_RATE_LIMITER`
 *
 * 読めるのは、その行をページで見られる所属者だけ (`feedbackAccess`)。所属していない・行が
 * 無い (取り下げ中を含む)・見えない行は、ほかのスタジオの API と同じく「無い」404 にする。
 * 受付を閉じたスタジオは読めるが書けない (403)。規約の同意は求めない (ADR 0045 — 作品を生む
 * 書き込みではない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../../../lib/http/api";
import { isSketchId } from "../../../../../../../../lib/sketches/id";
import {
  parseFeedbackInput,
  type FeedbackList,
} from "../../../../../../../../lib/studios/feedback";
import { checkFeedbackRateLimit } from "../../../../../../../../lib/studios/feedback-rate-limit";
import {
  createFeedback,
  getFeedbackContext,
  listFeedback,
  type FeedbackContext,
} from "../../../../../../../../lib/studios/feedback-store";
import { isStudioId } from "../../../../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../../../../lib/studios/release";

export const prerender = false;

const NO_STORE = { "Cache-Control": "private, no-store" };

function notFound(): Response {
  return jsonError(404, "not_found", "出された作品が見つかりません");
}

/** 読める文脈を引く。読めなければ 404 の応答。 */
async function readableContext(
  params: Record<string, string | undefined>,
  viewerId: number
): Promise<FeedbackContext | Response> {
  const id = params.id ?? "";
  const cid = params.cid ?? "";
  const sketchId = params.sketchId ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id) || !isStudioId(cid) || !isSketchId(sketchId)) {
    return notFound();
  }
  const context = await getFeedbackContext(env.DB, id, cid, sketchId, viewerId);
  if (context === null || !context.access.read) return notFound();
  return context;
}

export const GET: APIRoute = async ({ request, params }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.view");
  if (closed !== null) return closed;

  const context = await readableContext(params, auth.session.user.id);
  if (context instanceof Response) return context;

  const list: FeedbackList = {
    items: await listFeedback(env.DB, context),
    canWrite: context.access.write,
  };
  return Response.json(list, { headers: NO_STORE });
};

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;
  const userId = auth.session.user.id;

  const context = await readableContext(params, userId);
  if (context instanceof Response) return context;
  if (!context.access.write) {
    return jsonError(
      403,
      "studio_archived",
      "このスタジオは受付を閉じています。感想は読めますが、新しく書けません"
    );
  }

  const limited = await checkFeedbackRateLimit(
    env.FEEDBACK_RATE_LIMITER,
    userId
  );
  if (limited !== null) return limited;

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const parsed = parseFeedbackInput(read.body);
  if (!parsed.ok) return jsonError(400, "invalid_feedback", parsed.message);

  const item = await createFeedback(env.DB, context, parsed.body, now);
  if (item === null) return notFound();
  return Response.json(item, { status: 201, headers: NO_STORE });
};
