/**
 * 操作を記録するかを、本人が見る・変える (#1341 / ADR 0815 決定 4)。アカウント単位で効く。
 *
 * - `GET` … `{ recording }`
 * - `PUT` … 本文は `{ recording: boolean }`。止めると、ほかのタブや端末で続いている訪問も閉じる
 */

import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
} from "../../../lib/http/api";
import { requireResearchLog } from "../../../lib/stats/research-access";

export const prerender = false;

const PRIVATE = { "Cache-Control": "private, no-store" };

export const GET: APIRoute = async ({ request }) => {
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;
  const recording = await own.log.isRecording(own.userId);
  return Response.json({ recording }, { headers: PRIVATE });
};

export const PUT: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const own = await requireResearchLog(request);
  if ("response" in own) return own.response;

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const recording = (read.body as { recording?: unknown } | null)?.recording;
  if (typeof recording !== "boolean") {
    return jsonError(400, "invalid_input", "記録するかどうかを選んでください");
  }
  await own.log.setRecording(own.userId, recording);
  return Response.json({ recording }, { headers: PRIVATE });
};
