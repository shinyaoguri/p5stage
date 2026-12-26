import { env } from "cloudflare:workers";
import { sha256Hex } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { jsonError } from "../../../lib/http/api";
import { readBodyLimited } from "../../../lib/http/body";
import { checkDailyLimit } from "../../../lib/limits/response";
import { json, writer } from "../../../lib/stages/api";
import { validateGlb } from "../../../lib/stages/glb";
import { MODEL_BYTES, StageError } from "../../../lib/stages/model";
import {
  modelKey,
  registerModel,
  finishModel,
} from "../../../lib/stages/store";

export const prerender = false;
export const POST: APIRoute = async ({ request, url }) => {
  const owner = await writer(request, url, "stage.uploadModel");
  if (owner instanceof Response) return owner;
  const bytes = await readBodyLimited(request, MODEL_BYTES);
  if (!bytes) return jsonError(413, "too_large", "GLB は20MBまでです");
  try {
    validateGlb(bytes);
  } catch (error) {
    if (error instanceof StageError)
      return jsonError(400, "invalid_glb", error.message);
    throw error;
  }
  const limited = await checkDailyLimit(
    env.DB,
    owner,
    "upload",
    bytes.length,
    Date.now()
  );
  if (limited !== null) return limited;
  const hash = await sha256Hex(bytes);
  if (!(await registerModel(env.DB, owner, hash, bytes.length)))
    return jsonError(413, "quota", "保存できる容量が足りません");
  try {
    await env.BLOBS.put(modelKey(hash), bytes);
    await finishModel(env.DB, owner, hash);
  } catch (error) {
    await env.DB.prepare(
      "DELETE FROM stage_models WHERE owner_id=? AND sha256=? AND ready=0"
    )
      .bind(owner, hash)
      .run();
    throw error;
  }
  return json({ hash });
};
