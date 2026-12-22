/**
 * スタジオの感想を消す (#535 / ADR 0120 決定 5)。
 *
 * `DELETE` — 主催 (共同主催を含む) と書いた本人が消せる。行ごと消し、その感想への未処理の
 * 通報を片付ける。受付を閉じたスタジオでも消せる。読めない感想 (非所属者・見えない行・
 * 取り下げ中・無い) は「無い」404、読めるが消せない (主催でない他人の感想) は 403。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";
import { canDeleteFeedback } from "../../../../../lib/studios/feedback";
import {
  deleteFeedback,
  getFeedbackTarget,
} from "../../../../../lib/studios/feedback-store";
import { isStudioId } from "../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../lib/studios/release";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "感想が見つかりません");
}

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.close");
  if (closed !== null) return closed;
  const userId = auth.session.user.id;

  const id = params.id ?? "";
  const feedbackId = params.feedbackId ?? "";
  if (!isStudioId(id) || !isStudioId(feedbackId)) return notFound();

  const target = await getFeedbackTarget(env.DB, id, feedbackId, userId);
  if (target === null || !target.context.access.read) return notFound();
  if (
    !canDeleteFeedback(
      target.context.access,
      target.context.role,
      userId,
      target.authorId
    )
  ) {
    return jsonError(403, "forbidden", "ほかの人の感想は、主催だけが消せます");
  }

  if (!(await deleteFeedback(env.DB, id, feedbackId, now))) return notFound();
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
