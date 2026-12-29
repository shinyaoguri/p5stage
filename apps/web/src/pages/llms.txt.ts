import type { APIRoute } from "astro";

import { siteGuide } from "../lib/http/markdown-response";
import { englishOffered, guideFeatures } from "../lib/release/access";

/** `/ja/` を持たないファイルなので、英語を提供している環境では英語だけを返す (#1315)。 */
export const GET: APIRoute = ({ request }) =>
  new Response(
    siteGuide(
      { locale: englishOffered(request) ? "en" : "ja", base: "" },
      guideFeatures(request)
    ),
    {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    }
  );
