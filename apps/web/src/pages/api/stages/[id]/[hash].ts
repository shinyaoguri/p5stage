import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { jsonError } from "../../../../lib/http/api";
import { getStage, modelKey } from "../../../../lib/stages/store";
export const prerender = false;
export const GET: APIRoute = async ({ params }) => {
  const stage = await getStage(env.DB, params.id ?? "");
  const hash = params.hash;
  if (!hash || !stage?.scene.solids.some((s) => s.hash === hash))
    return jsonError(404, "not_found");
  const model = await env.BLOBS.get(modelKey(hash));
  return model
    ? new Response(model.body, {
        headers: {
          "Content-Type": "model/gltf-binary",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      })
    : jsonError(404, "not_found");
};
