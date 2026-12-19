import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { jsonError } from "../../../../lib/http/api";
import { json, save } from "../../../../lib/stages/api";
import { getStage } from "../../../../lib/stages/store";
export const prerender = false;
export const GET: APIRoute = async ({ params }) => {
  const stage = await getStage(env.DB, params.id ?? "");
  return stage ? json(stage) : jsonError(404, "not_found");
};
export const PUT: APIRoute = ({ request, url, params }) =>
  save(request, url, params.id ?? "");
