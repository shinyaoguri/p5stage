/**
 * スタジオを作る (#207 / #282、ADR 0035・0043)。
 *
 * 作った人は host として所属し、招待 URL の鍵が 1 つできる。鍵は作った本人にだけ
 * 返す (応答は共有キャッシュに載せない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../lib/limits/response";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";
import { StudioInputError, parseStudioInput } from "../../../lib/studios/input";
import { studioPath } from "../../../lib/studios/paths";
import { studioUnavailable } from "../../../lib/studios/release";
import { createStudio } from "../../../lib/studios/store";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.create");
  if (closed !== null) return closed;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let input;
  try {
    input = parseStudioInput(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const limited = await checkDailyLimit(
    env.DB,
    auth.session.user.id,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return limited;

  let created;
  try {
    created = await createStudio(
      env.DB,
      auth.session.user.id,
      input,
      Date.now()
    );
  } catch (error) {
    return creationLimitResponse(error);
  }

  return Response.json(
    {
      studio: created.studio,
      inviteToken: created.inviteToken,
      next: studioPath(created.studio.id),
    },
    { status: 201, headers: { "Cache-Control": "private, no-store" } }
  );
};
