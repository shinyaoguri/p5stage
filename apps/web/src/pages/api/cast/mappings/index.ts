/** Cast のマッピングの一覧と新規の保存 (#1349)。ステージの設定と版には触れない。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  invalidMapping,
  mappingResponse,
  requireCastUser,
  requireMappableStage,
} from "../../../../lib/cast/mapping-access";
import {
  createMapping,
  listMappings,
  parseMappingInput,
} from "../../../../lib/cast/mappings";
import { readJsonBody } from "../../../../lib/http/api";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../../lib/limits/response";

export const prerender = false;

/** そのステージに自分が保存したもの。 */
export const GET: APIRoute = async ({ request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const found = await requireMappableStage(
    request,
    url.searchParams.get("stage") ?? ""
  );
  if ("response" in found) return found.response;
  return mappingResponse({
    mappings: await listMappings(env.DB, user.userId, found.stage.id),
  });
};

export const POST: APIRoute = async ({ request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const found = await requireMappableStage(
    request,
    url.searchParams.get("stage") ?? ""
  );
  if ("response" in found) return found.response;
  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const input = parseMappingInput(read.body, found.stage);
  if (input === null) return invalidMapping();
  const limited = await checkDailyLimit(
    env.DB,
    user.userId,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return limited;
  try {
    return mappingResponse(
      await createMapping(env.DB, user.userId, found.stage.id, input),
      201
    );
  } catch (error) {
    return creationLimitResponse(error);
  }
};
