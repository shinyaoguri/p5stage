import type { APIRoute } from "astro";

import { SITE_GUIDE } from "../lib/http/markdown-response";

export const GET: APIRoute = () =>
  new Response(SITE_GUIDE, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
