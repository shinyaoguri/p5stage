/**
 * 作者が見る、自分の作品の版のメモのすべて (#1566 / ADR 1566)。
 *
 * `GET /api/sketches/:id/notes` → `{ notes: [{ revision, note }] }`
 *
 * ほかの人には、作品ページと版の一覧が、見せてよい版の分だけを渡す。作者は書いた直後に開き直しても
 * 今の文が見えるよう、共有キャッシュを通さずにここから引く。他人の作品と無い作品は同じ 404。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../../lib/http/api";
import { revisionNotesOffered } from "../../../../lib/release/access";
import { isSketchId } from "../../../../lib/sketches/id";
import { allNotes } from "../../../../lib/sketches/revision-notes";
import { listableGistId } from "../../../../lib/sketches/revision-view";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const GET: APIRoute = async ({ params, request }) => {
  if (!revisionNotesOffered(request)) return notFound();
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();
  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id)
    return notFound();
  const gistId = listableGistId(sketch);
  return Response.json(
    { notes: gistId === null ? [] : await allNotes(env.DB, gistId) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
