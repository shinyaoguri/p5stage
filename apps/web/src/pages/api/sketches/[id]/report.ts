/**
 * 作品の通報 (#451 / ADR 0085 の決定 1・3)。
 *
 * `POST` — 本文 `{ reason, note? }`。ログインした人が他人の作品を通報する。同じ人の
 * 2 度目は前の通報を上書きする。別々の人の未処理の通報がたまると、運営が判断するまで
 * 一覧から仮に外す (`REPORT_HOLD_THRESHOLD`)。応答は 204 で、外れたかどうかは返さない。
 *
 * 規約への同意は求めない (作品を生む書き込みではない — ADR 0045)。頻度の上限は
 * 作品を引く前に数える (`lib/moderation/report-rate-limit.ts`)。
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
  planReport,
  REPORT_HOLD_THRESHOLD,
} from "../../../../lib/moderation/report";
import { checkReportRateLimit } from "../../../../lib/moderation/report-rate-limit";
import { submitSketchReport } from "../../../../lib/moderation/store";
import { isSketchId } from "../../../../lib/sketches/id";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const reporterId = auth.session.user.id;

  const limited = await checkReportRateLimit(
    env.REPORT_RATE_LIMITER,
    reporterId
  );
  if (limited !== null) return limited;

  const id = params.id ?? "";
  if (!isSketchId(id)) {
    return jsonError(404, "not_found", "作品が見つかりません");
  }

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const parsed = parseReportInput(read.body);
  if (!parsed.ok) return jsonError(400, "invalid_report", parsed.message);

  // tombstone は「無い」扱い (getSketch が引かない)。
  const plan = planReport(await getSketch(env.DB, id), reporterId);
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  await submitSketchReport(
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
