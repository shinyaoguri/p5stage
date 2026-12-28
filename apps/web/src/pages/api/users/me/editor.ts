/**
 * 本人のエディタに当てるスケッチを、読む・選ぶ (#491 / ADR 0491)。
 *
 * - `GET` … 選んでいる作品 (`sketchId`) と、その `editor.css`・`editor.js` の中身 (`files`)。`userId` は、
 *   端末に残した確認の記録がこの人のものかを確かめるのに使う
 * - `PUT` … 本文は `{ sketchId }`。null ならやめる。選べるのは本人の作品だけで、そうでなければ 404
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { editorCustomizationOffered } from "../../../../lib/release/access";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  loadEditorSketch,
  setEditorSketch,
} from "../../../../lib/users/editor-sketch";

export const prerender = false;

const PRIVATE = { "Cache-Control": "private, no-store" };

const notOffered = () => jsonError(404, "not_found", "見つかりません");

export const GET: APIRoute = async ({ request }) => {
  if (!editorCustomizationOffered(request)) return notOffered();
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;
  return Response.json(
    { userId, ...(await loadEditorSketch(userId)) },
    { headers: PRIVATE }
  );
};

export const PUT: APIRoute = async ({ request, url }) => {
  if (!editorCustomizationOffered(request)) return notOffered();
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  const { sketchId } = (parsed.body ?? {}) as { sketchId?: unknown };
  if (
    sketchId !== null &&
    (typeof sketchId !== "string" || !isSketchId(sketchId))
  )
    return jsonError(400, "invalid_input", "作品 ID の形が違います");

  if (!(await setEditorSketch(env.DB, auth.session.user.id, sketchId)))
    return jsonError(404, "not_found", "選べる作品が見つかりません");
  return Response.json({ sketchId }, { headers: PRIVATE });
};
