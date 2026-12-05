/**
 * クラスを作る (#207 / ADR 0035)。
 *
 * 作った人は teacher として所属し、招待 URL の鍵が 1 つできる。鍵は作った本人にだけ
 * 返す (応答は共有キャッシュに載せない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { ClassInputError, parseClassInput } from "../../../lib/classes/input";
import { classPath } from "../../../lib/classes/paths";
import { createClass } from "../../../lib/classes/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let input;
  try {
    input = parseClassInput(parsed.body);
  } catch (error) {
    if (error instanceof ClassInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const created = await createClass(
    env.DB,
    auth.session.user.id,
    input,
    Date.now()
  );

  return Response.json(
    {
      class: created.class,
      inviteToken: created.inviteToken,
      next: classPath(created.class.id),
    },
    { status: 201, headers: { "Cache-Control": "private, no-store" } }
  );
};
