/**
 * 版にメモを付ける (#1566 / ADR 1566)。
 *
 * - `PUT` `{ note: string }` → `{ note }` (整えた文)。空なら消す
 *
 * 既にある版に後から付けるだけで、Gist にも版にも触らない。書けるのは**作者本人だけ**。他人の作品・
 * 無い作品・p5stage が持っていない版は同じ 404 (存在を漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../lib/http/api";
import { revisionNotesOffered } from "../../../../../../lib/release/access";
import { isSketchId } from "../../../../../../lib/sketches/id";
import {
  NOTE_MAX_LENGTH,
  normalizeNote,
  noteProblem,
} from "../../../../../../lib/sketches/note-text";
import { writeNote } from "../../../../../../lib/sketches/revision-notes";
import {
  isRevisionSha,
  listableGistId,
} from "../../../../../../lib/sketches/revision-view";
import { getSketch } from "../../../../../../lib/sketches/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "版が見つかりません");
}

export const PUT: APIRoute = async ({ params, request, url }) => {
  if (!revisionNotesOffered(request)) return notFound();
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  const revision = params.rev ?? "";
  if (!isSketchId(id) || !isRevisionSha(revision)) return notFound();

  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const text = (read.body as { note?: unknown } | null)?.note;
  if (typeof text !== "string")
    return jsonError(400, "invalid_body", "note は文字列です");
  const note = normalizeNote(text);
  switch (noteProblem(note)) {
    case "note_too_long":
      return jsonError(
        400,
        "note_too_long",
        `メモは ${NOTE_MAX_LENGTH} 文字までです`
      );
    case "note_secret":
      return jsonError(
        400,
        "note_secret",
        "トークンや鍵のような文字列が入っています。取り除いてください"
      );
    case "note_path":
      return jsonError(
        400,
        "note_path",
        "端末のフォルダの場所が入っています。取り除いてください"
      );
    case null:
      break;
  }

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id)
    return notFound();
  const gistId = listableGistId(sketch);
  if (
    gistId === null ||
    !(await writeNote(env.DB, gistId, revision, note, now))
  )
    return notFound();
  return Response.json({ note }, { headers: { "Cache-Control": "no-store" } });
};
