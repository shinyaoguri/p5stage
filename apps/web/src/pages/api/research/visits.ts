/**
 * 操作を記録する訪問を始める (#1341 / ADR 0815 決定 5)。
 *
 * `POST` … `{ visit }`。訪問の ID は研究用の Worker が作る。止めている人・集めない接続元では
 * `null` で、送る側はその表示では記録しない。
 */

import type { APIRoute } from "astro";

import { rejectForeignOrigin } from "../../../lib/http/api";
import {
  requireResearchLog,
  researchCollects,
} from "../../../lib/stats/research-access";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;

  const visit = researchCollects(request, url)
    ? await own.log.startVisit(own.userId)
    : null;
  return Response.json(
    { visit },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
