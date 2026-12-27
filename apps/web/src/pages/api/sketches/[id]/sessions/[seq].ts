/**
 * 編集の回を後から引っ込める (#1499 / ADR 0156 決定 3)。
 *
 * - `PUT` `{ hidden: boolean }` — その回の版を作者以外に見せない・見せる (冪等)
 *
 * 書けるのは**作者本人だけ**。他人の作品・無い作品・無い回は同じ 404 (存在を漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";
import { setSessionHidden } from "../../../../../lib/sketches/hidden-sessions";
import { isSketchId } from "../../../../../lib/sketches/id";
import { getSketch } from "../../../../../lib/sketches/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "編集の回が見つかりません");
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  const seq = params.seq ?? "";
  if (!isSketchId(id) || !/^[1-9][0-9]{0,8}$/.test(seq)) return notFound();

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const hidden = (read.body as { hidden?: unknown } | null)?.hidden;
  if (typeof hidden !== "boolean") {
    return jsonError(400, "invalid_body", "hidden は true か false です");
  }

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }
  if (!(await setSessionHidden(env.DB, sketch, Number(seq), hidden, now))) {
    return notFound();
  }
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
