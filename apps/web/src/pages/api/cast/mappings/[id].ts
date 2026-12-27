/**
 * 保存したマッピングを開く・上書きする (#1349)。開くのはログインしていない人にもできる (#1114)。
 * 上書きできるのは持ち主だけ。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  invalidMapping,
  mappingResponse,
  requireCastUser,
  requireReadableMapping,
} from "../../../../lib/cast/mapping-access";
import {
  parseMappingInput,
  updateMapping,
} from "../../../../lib/cast/mappings";
import { requireCastViewer } from "../../../../lib/cast/work-access";
import { jsonError, readJsonBody } from "../../../../lib/http/api";

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => {
  const viewer = await requireCastViewer(request);
  if ("response" in viewer) return viewer.response;
  const found = await requireReadableMapping(request, params.id ?? "");
  return "response" in found ? found.response : mappingResponse(found.stored);
};

export const PUT: APIRoute = async ({ params, request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const found = await requireReadableMapping(request, params.id ?? "");
  if ("response" in found) return found.response;
  const { stage, stored } = found;
  if (stored.ownerId !== user.userId)
    return jsonError(403, "forbidden", "持ち主だけが書き換えられます");
  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const input = parseMappingInput(read.body, stage);
  if (input === null) return invalidMapping();
  const { revision } = read.body as { revision?: unknown };
  const updated = Number.isInteger(revision)
    ? await updateMapping(
        env.DB,
        user.userId,
        stored.id,
        revision as number,
        input
      )
    : null;
  return updated === null
    ? jsonError(
        409,
        "conflict",
        "別の画面で保存されました。今の形を残すには「別に保存」を押してください"
      )
    : mappingResponse(updated);
};
