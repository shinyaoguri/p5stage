import {
  ROBOTS_PATH,
  closedRobotsTxt,
  resolveOrigins,
  robotsResponse,
} from "@p5stage/shared";

import { withSecurityHeaders } from "./headers";
import { injectWebOrigin, isHtmlResponse } from "./inject-origin";
import { servesOrigin } from "./served-origin";

export default {
  async fetch(request, env): Promise<Response> {
    // 本体と別オリジンであることを実行時に確かめる。同一だと隔離が成立しない。
    const url = new URL(request.url);
    const origin = url.origin;
    const { web } = resolveOrigins({
      web: env.PUBLIC_WEB_ORIGIN,
      preview: origin,
    });

    // 実行オリジンは検索にも載せる理由が無いので、すべてのクローラを断る (#680 / ADR 0107)。
    // ワイルドカードのルートが拾ったほかのホスト名も、同じ答えでよいので先に返す。
    if (url.pathname === ROBOTS_PATH) {
      return withSecurityHeaders(robotsResponse(closedRobotsTxt()), web);
    }

    // ワイルドカードのルートが拾った、実行オリジンでないホスト名は断る (#662)。
    if (
      !servesOrigin(origin, {
        web,
        preview: env.PUBLIC_PREVIEW_ORIGIN,
        sketchTemplate: env.PUBLIC_SKETCH_ORIGIN_TEMPLATE,
      })
    ) {
      return withSecurityHeaders(
        new Response("Not Found", { status: 404 }),
        web
      );
    }

    const asset = await env.ASSETS.fetch(request);
    const response = withSecurityHeaders(asset, web);
    if (!isHtmlResponse(response)) return response;

    // ランナーが postMessage の相手を判別できるよう、本体オリジンを埋め込む。
    const html = injectWebOrigin(await response.text(), web);
    const headers = new Headers(response.headers);
    // 本文を差し替えたので、元の長さは意味を失う。
    headers.delete("Content-Length");
    return new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
} satisfies ExportedHandler<Env>;
