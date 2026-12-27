/**
 * コレクションの上演の案内と、実際に映した作品を書き換える (#1451 / ADR 1451)。主催だけ。
 * 本文は `ShowChange` (`show: null` で案内をやめる)。
 *
 * 主催でない・コレクションが無い、はどちらも同じ 404 (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../lib/http/api";
import { isStudioId } from "../../../../../../lib/studios/id";
import {
  parseShowChange,
  StudioInputError,
} from "../../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../../lib/studios/release";
import { setCollectionShow } from "../../../../../../lib/studios/store";

export const prerender = false;

const notFound = (): Response =>
  jsonError(404, "not_found", "コレクションが見つかりません");

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  let change;
  try {
    change = parseShowChange(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }
  if (!(await setCollectionShow(env.DB, id, cid, auth.session.user.id, change)))
    return notFound();
  return Response.json(
    { saved: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
