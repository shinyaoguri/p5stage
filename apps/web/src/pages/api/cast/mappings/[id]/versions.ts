/** マッピングを前の状態に戻すための控え (#1535)。持ち主だけが見られる。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  mappingResponse,
  requireCastUser,
  requireReadableMapping,
} from "../../../../../lib/cast/mapping-access";
import { listKept } from "../../../../../lib/cast/mappings";
import { jsonError } from "../../../../../lib/http/api";

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const found = await requireReadableMapping(request, params.id ?? "");
  if ("response" in found) return found.response;
  if (found.stored.ownerId !== user.userId)
    return jsonError(403, "forbidden", "持ち主だけが見られます");
  return mappingResponse({ versions: await listKept(env.DB, found.stored.id) });
};
