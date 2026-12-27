/**
 * 操作の記録を足す (#1341 / ADR 0815 決定 3〜5)。
 *
 * `POST` … 本文は操作の配列 (`parseResearchLogEvents`)。応答は `{ open }` で、`false` なら
 * その訪問はもう使えない (止めた・全部消した・期限が過ぎた・別の人の訪問)。送る側は訪問を捨てる。
 * 持ち主・設定・期限は、研究用の Worker が書く文の中で確かめる。
 */

import { parseResearchLogEvents } from "@p5stage/shared";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
} from "../../../../../lib/http/api";
import {
  requireResearchLog,
  researchCollects,
} from "../../../../../lib/stats/research-access";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const events = parseResearchLogEvents(read.body);
  if (events === null) {
    return jsonError(400, "invalid_input", "記録の形が正しくありません");
  }

  const result = researchCollects(request, url)
    ? await own.log.append(own.userId, params.id ?? "", events)
    : "closed";
  if (result === "limited") {
    return jsonError(429, "rate_limited", "しばらくしてから送ってください");
  }
  return Response.json(
    { open: result === "open" },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
