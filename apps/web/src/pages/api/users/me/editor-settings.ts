/**
 * 本人のエディタの設定を、端末の間で揃える (#1571 / ADR 1571)。
 *
 * - `GET` … `{ userId, settings }`。`settings` は既定から変えた項目で、まだ一度も揃えていなければ null。
 *   エディタを開くたびに引くので、ログインしていなければ誤りにせず null を返す
 * - `PATCH` … 本文は変えた項目だけ。値が null なら既定に戻す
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
import {
  loadAccountSettings,
  parseSettingsPatch,
  patchAccountSettings,
} from "../../../../lib/users/editor-settings";

export const prerender = false;

const PRIVATE = { "Cache-Control": "private, no-store" };

const notOffered = (request: Request): Response | null =>
  editorCustomizationOffered(request)
    ? null
    : jsonError(404, "not_found", "見つかりません");

export const GET: APIRoute = async ({ request }) => {
  const missing = notOffered(request);
  if (missing !== null) return missing;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth)
    return auth.response.status === 401
      ? Response.json(null, { headers: PRIVATE })
      : auth.response;
  const userId = auth.session.user.id;
  return Response.json(
    { userId, settings: await loadAccountSettings(env.DB, userId) },
    { headers: PRIVATE }
  );
};

export const PATCH: APIRoute = async ({ request, url }) => {
  const refused = notOffered(request) ?? rejectForeignOrigin(request, url);
  if (refused !== null) return refused;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const patch = parseSettingsPatch(parsed.body);
  if (
    patch === null ||
    !(await patchAccountSettings(env.DB, auth.session.user.id, patch))
  )
    return jsonError(400, "invalid_input", "設定の形が違います");
  return new Response(null, { status: 204, headers: PRIVATE });
};
