/**
 * スタジオの通報 (#529 / ADR 0085 の追記)。
 *
 * `POST` — 本文 `{ reason, note? }`。ログインした人がスタジオ全体を通報する (どの回の
 * どこかは `note` に書く)。作品の通報 (`/api/sketches/:id/report`) と同じ表・同じ頻度の
 * 上限 (`REPORT_RATE_LIMITER`、鍵は利用者 ID) に載せる。同じ人の 2 度目は前の通報を
 * 上書きし、別々の人の未処理の通報がたまると、運営が判断するまで一覧から仮に外す
 * (`REPORT_HOLD_THRESHOLD`)。応答は 204 で、外れたかどうかは返さない。
 *
 * 主催 (共同主催を含む) は自分のスタジオを通報できない。見られないスタジオ (`members` の
 * 非所属者) と削除したスタジオは、ほかの API と同じく「無い」404 にする。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import {
  parseReportInput,
  planStudioReport,
  REPORT_HOLD_THRESHOLD,
} from "../../../../lib/moderation/report";
import { checkReportRateLimit } from "../../../../lib/moderation/report-rate-limit";
import { submitStudioReport } from "../../../../lib/moderation/store";
import { isStudioId } from "../../../../lib/studios/id";
import { studioUnavailable } from "../../../../lib/studios/release";
import { getStudioReportSubject } from "../../../../lib/studios/store";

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
  if (!isStudioId(id)) {
    return jsonError(404, "not_found", "スタジオが見つかりません");
  }

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const parsed = parseReportInput(read.body);
  if (!parsed.ok) return jsonError(400, "invalid_report", parsed.message);

  const plan = planStudioReport(
    await getStudioReportSubject(env.DB, id, reporterId)
  );
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  await submitStudioReport(
    env.DB,
    id,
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
