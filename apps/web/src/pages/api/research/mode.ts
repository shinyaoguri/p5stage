/**
 * 作品ページが研究用の記録をどう送るか (#1341 / ADR 0815 決定 1)。
 *
 * `GET` … `{ mode }`。`off` (送らない)・`counts` (件数だけ)・`log` (操作の記録) のどれか。
 * 作品ページの HTML は誰にでも同じものを返すので、人による違いはここで答える。
 */

import type { APIRoute } from "astro";

import { currentSession } from "../../../lib/session/context";
import {
  researchCollects,
  researchMode,
} from "../../../lib/stats/research-access";

export const prerender = false;

export const GET: APIRoute = async ({ request, url }) => {
  const mode = await researchMode(
    researchCollects(request, url),
    async () => (await currentSession(request, Date.now()))?.user.id ?? null
  );
  return Response.json(
    { mode },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
