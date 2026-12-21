import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { stageAccess } from "../../../lib/stages/access";
import { jsonError } from "../../../lib/http/api";
import { json, save } from "../../../lib/stages/api";
import { publicStages } from "../../../lib/stages/store";
export const prerender = false;
export const GET: APIRoute = async ({ request, url }) =>
  !(await stageAccess(request)).browse
    ? jsonError(404, "not_found")
    : json(
        await publicStages(env.DB, url.searchParams.get("owner") ?? undefined)
      );
export const POST: APIRoute = ({ request, url }) => save(request, url);
