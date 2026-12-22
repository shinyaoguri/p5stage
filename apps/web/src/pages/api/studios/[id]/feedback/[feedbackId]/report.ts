/**
 * スタジオの感想の通報 (#535 / ADR 0120 決定 6 — ADR 0085 の仕組みに種類 `feedback` を足す)。
 *
 * `POST` — 本文 `{ reason, note? }`。その感想を読める所属者のうち、書いた本人以外が通報できる
 * (主催も)。作品・スタジオの通報と同じ表・同じ頻度の上限 (`REPORT_RATE_LIMITER`、鍵は利用者
 * ID)。別々の人の未処理の通報がたまると、運営が判断するまで書いた本人以外に見せない
 * (`REPORT_HOLD_THRESHOLD`)。応答は 204 で、隠れたかどうかは返さない。
 *
 * 読めない感想は「無い」404 (存在を確かめさせない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../lib/http/api";
import {
  parseReportInput,
  planFeedbackReport,
  REPORT_HOLD_THRESHOLD,
} from "../../../../../../lib/moderation/report";
import { checkReportRateLimit } from "../../../../../../lib/moderation/report-rate-limit";
import { submitFeedbackReport } from "../../../../../../lib/moderation/store";
import { getFeedbackTarget } from "../../../../../../lib/studios/feedback-store";
import { isStudioId } from "../../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../../lib/studios/release";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.view");
  if (closed !== null) return closed;
  const reporterId = auth.session.user.id;

  const limited = await checkReportRateLimit(
    env.REPORT_RATE_LIMITER,
    reporterId
  );
  if (limited !== null) return limited;

  const id = params.id ?? "";
  const feedbackId = params.feedbackId ?? "";
  if (!isStudioId(id) || !isStudioId(feedbackId)) {
    return jsonError(404, "not_found", "感想が見つかりません");
  }

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const parsed = parseReportInput(read.body);
  if (!parsed.ok) return jsonError(400, "invalid_report", parsed.message);

  const target = await getFeedbackTarget(env.DB, id, feedbackId, reporterId);
  const plan = planFeedbackReport(
    // 処分中の感想は書いた本人にしか見えない (ほかの人には「無い」)。
    target === null ||
      !target.context.access.read ||
      (target.held && target.authorId !== reporterId)
      ? null
      : { own: target.authorId === reporterId }
  );
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  await submitFeedbackReport(
    env.DB,
    feedbackId,
    reporterId,
    parsed.input,
    REPORT_HOLD_THRESHOLD,
    Date.now()
  );
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
