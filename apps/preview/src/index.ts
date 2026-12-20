import {
  ROBOTS_PATH,
  checkOrigins,
  closedRobotsTxt,
  resolveOrigins,
  robotsResponse,
} from "@p5stage/shared";

import { withSecurityHeaders } from "./headers";
import { injectWebOrigin, isHtmlResponse } from "./inject-origin";
import { embedderFor } from "./served-origin";

// ci.yml が PR 用の版にだけ渡す本体の別名。PR 番号とアカウントも対で確かめる。
function isPrPreview(origin: string, web: string): boolean {
  return (
    /^https:\/\/pr-\d+-p5stage-web\.[\w-]+\.workers\.dev$/.test(web) &&
    origin === web.replace("-p5stage-web.", "-p5stage-preview.")
  );
}

export default {
  async fetch(request, env): Promise<Response> {
    // 本体と別オリジンであることを実行時に確かめる。同一だと隔離が成立しない。
    const url = new URL(request.url);
    const origin = url.origin;
    const values = env as unknown as Record<string, unknown>;
    const environment = checkOrigins(values, "preview");
    const pr =
      values.P5STAGE_ENVIRONMENT === undefined &&
      isPrPreview(origin, env.PUBLIC_WEB_ORIGIN);
    // Dev・Beta には PR 用の workers.dev や別環境のホストから入れない。
    if (
      (environment === null && !pr) ||
      (!pr &&
        environment !== "local" &&
        (url.protocol !== "https:" ||
          url.port !== "" ||
          !url.hostname.endsWith(
            "." + new URL(env.PUBLIC_WEB_ORIGIN).hostname
          )))
    ) {
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }
    const { web } = resolveOrigins({
      web: env.PUBLIC_WEB_ORIGIN,
      preview: origin,
    });

    // 実行オリジンは検索にも載せる理由が無いので、すべてのクローラを断る (#680 / ADR 0107)。
    // ワイルドカードのルートが拾ったほかのホスト名も、同じ答えでよいので先に返す。
    if (url.pathname === ROBOTS_PATH) {
      return withSecurityHeaders(robotsResponse(closedRobotsTxt()), web);
    }

    // ワイルドカードのルートが拾った、実行オリジンでないホスト名は断る (#662)。受けるなら、
    // その文書を埋め込める親 (本体か、cast の使い捨ての実行オリジンなら cast の画面 — #673)。
    const parent = embedderFor(origin, {
      web,
      preview: env.PUBLIC_PREVIEW_ORIGIN,
      sketchTemplate: env.PUBLIC_SKETCH_ORIGIN_TEMPLATE,
      cast: env.PUBLIC_CAST_ORIGIN,
      castRunTemplate: env.PUBLIC_CAST_RUN_ORIGIN_TEMPLATE,
    });
    if (parent === null) {
      return withSecurityHeaders(
        new Response("Not Found", { status: 404 }),
        web
      );
    }

    const asset = await env.ASSETS.fetch(request);
    const response = withSecurityHeaders(asset, parent);
    if (!isHtmlResponse(response)) return response;

    // ランナーが postMessage の相手を判別できるよう、埋め込む親のオリジンを埋め込む。
    const html = injectWebOrigin(await response.text(), parent);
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
