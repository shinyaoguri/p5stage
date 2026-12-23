/** Cast で作品を選んだときの確認 (#1213)。中身は返さない。開始の直前に `perform` がもう一度確かめる。 */

import type { APIRoute } from "astro";

import { requirePerformableWork } from "../../../../../lib/cast/work-access";

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => {
  const found = await requirePerformableWork(request, params.id ?? "");
  if ("response" in found) return found.response;
  return Response.json(
    { work: found.work },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
