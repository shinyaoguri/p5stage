import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { json, save } from "../../../lib/stages/api";
import { publicStages } from "../../../lib/stages/store";
export const prerender = false;
export const GET: APIRoute = async ({ url }) =>
  json(await publicStages(env.DB, url.searchParams.get("owner") ?? undefined));
export const POST: APIRoute = ({ request, url }) => save(request, url);
