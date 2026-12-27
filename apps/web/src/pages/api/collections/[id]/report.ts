/**
 * 個人のコレクションの通報 (#1540 / ADR 0085 の追記)。
 *
 * `POST` — 本文 `{ reason, note? }`。ログインした人がコレクション全体を通報する。作品の通報と
 * 同じ表・同じ頻度の上限に載せる。応答は 204 で、一覧から外れたかどうかは返さない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { collectionIdOf, done } from "../../../../lib/collections/api";
import { getUserCollection } from "../../../../lib/collections/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import {
  parseReportInput,
  planCollectionReport,
  REPORT_HOLD_THRESHOLD,
} from "../../../../lib/moderation/report";
import { checkReportRateLimit } from "../../../../lib/moderation/report-rate-limit";
import { submitCollectionReport } from "../../../../lib/moderation/store";
import { canUseOperation } from "../../../../lib/release/access";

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

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const parsed = parseReportInput(read.body);
  if (!parsed.ok) return jsonError(400, "invalid_report", parsed.message);

  const id = collectionIdOf(params.id) ?? "";
  const collection =
    id !== "" &&
    canUseOperation(request, auth.session, { kind: "collection.view" })
      ? await getUserCollection(env.DB, id, reporterId)
      : null;
  const plan = planCollectionReport(collection, reporterId);
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  await submitCollectionReport(
    env.DB,
    id,
    reporterId,
    parsed.input,
    REPORT_HOLD_THRESHOLD,
    Date.now()
  );
  return done();
};
