/**
 * 上演していることを、ステージのページに出す・下げる (#1508 / ADR 1508)。`?stage=` のステージで働く。
 *
 * 出せるのは、公開のステージで、その人が映してよい作品だけ。上演そのものには手を付けない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  requireCastUser,
  requireMappableStage,
} from "../../../lib/cast/mapping-access";
import { requirePerformableWork } from "../../../lib/cast/work-access";
import { jsonError, readJsonBody } from "../../../lib/http/api";
import {
  endPerformance,
  hidePerformance,
  notePerformance,
} from "../../../lib/stages/performances";

export const prerender = false;

const STAGE = "stage";
/** ステージの持ち主が、ほかの人の上演を外すときの、上演している人。 */
const PERFORMER = "performer";
const UUID = /^[a-f0-9-]{36}$/;

const done = () =>
  new Response(null, {
    status: 204,
    headers: { "Cache-Control": "private, no-store" },
  });

export const PUT: APIRoute = async ({ request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const found = await requireMappableStage(
    request,
    url.searchParams.get(STAGE) ?? ""
  );
  if ("response" in found) return found.response;
  if (found.stage.visibility !== "public")
    return jsonError(404, "not_found", "公開のステージではありません");
  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const { work, mapping } = (read.body ?? {}) as {
    work?: unknown;
    mapping?: unknown;
  };
  const listed = await requirePerformableWork(
    request,
    typeof work === "string" ? work : ""
  );
  if ("response" in listed) return listed.response;
  await notePerformance(
    env.DB,
    {
      stageId: found.stage.id,
      performerId: user.userId,
      sketchId: listed.sketch.id,
      mappingId:
        typeof mapping === "string" && UUID.test(mapping) ? mapping : null,
    },
    Date.now()
  );
  return done();
};

export const DELETE: APIRoute = async ({ request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const stageId = url.searchParams.get(STAGE) ?? "";
  const performer = url.searchParams.get(PERFORMER);
  if (performer === null) {
    await endPerformance(env.DB, stageId, user.userId);
    return done();
  }
  const found = await requireMappableStage(request, stageId);
  if ("response" in found) return found.response;
  if (found.stage.ownerId !== user.userId)
    return jsonError(403, "forbidden", "持ち主だけが外せます");
  await hidePerformance(env.DB, stageId, performer);
  return done();
};
