/**
 * PR のデモの Worker (#1607 / ADR 1607)。本体と実行環境を 1 つにまとめ、ホスト名で振り分ける。
 *
 * 本体の Worker をそのまま動かし、GitHub への要求だけを中の偽物へ向ける。D1 と R2 の差し替えは
 * `cloudflare-workers.ts`。ブラウザから見たオリジンは本番と同じく分かれる。
 */
import { DEMO_HEADER, environmentOrigins, isDemoName } from "@p5stage/shared";

import runner from "../../../preview/src/index";
import app from "../worker";
import { demoStore } from "./bindings";

export { GistSyncQueue, SketchChannel } from "../worker";
export { DemoStore } from "./store";

/** 本体の `GITHUB_TEST_ORIGIN`。つながる先は無く、下の `fetch` が受け取る。 */
const GITHUB_ORIGIN = "http://localhost:8789";
const GITHUB_PATH = "/_demo/github";
/** 実行環境のファイルの置き場 (scripts/demo.ts)。 */
const RUNNER_PATH = "/_demo/runner";

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const request = new Request(input as RequestInfo, init);
  return new URL(request.url).origin === GITHUB_ORIGIN
    ? demoStore().fetch(request)
    : realFetch(request);
};

const serveRunner: ExportedHandlerFetchHandler<Env> = (request, bindings) => {
  const ASSETS = {
    fetch(input: Request) {
      const url = new URL(input.url);
      url.pathname = RUNNER_PATH + url.pathname;
      return (bindings as unknown as { ASSETS: Fetcher }).ASSETS.fetch(
        new Request(url, input)
      );
    },
  };
  return runner.fetch(request, { ...bindings, ASSETS } as unknown as Env);
};

const serveApp: ExportedHandlerFetchHandler<Env> = async (
  request,
  bindings,
  ctx
) => {
  const url = new URL(request.url);
  if (url.pathname === `${GITHUB_PATH}/login/oauth/authorize`)
    return demoStore().fetch(
      `${GITHUB_ORIGIN}/login/oauth/authorize${url.search}`,
      { redirect: "manual" }
    );
  // 見本と実行環境のファイルは、本体のホストからは配らない。
  if (url.pathname.startsWith("/_demo/"))
    return new Response(null, { status: 404 });

  const response = await app.fetch(request, bindings, ctx);
  const location = response.headers.get("Location");
  // ログインの行き先はブラウザが開くので、同じホストの中に置き換える。
  if (location?.startsWith(`${GITHUB_ORIGIN}/`) !== true) return response;
  const headers = new Headers(response.headers);
  headers.set("Location", GITHUB_PATH + location.slice(GITHUB_ORIGIN.length));
  return new Response(null, { status: response.status, headers });
};

/** 入口 (apps/demo-gate) が、この場所に今どの PR が入っているかを知るための印。 */
function stamped(response: Response, name: string): Response {
  const headers = new Headers(response.headers);
  headers.set(DEMO_HEADER, name);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
    webSocket: response.webSocket,
  });
}

export default {
  async fetch(request, bindings, ctx) {
    const name = (bindings as unknown as Record<string, unknown>)
      .P5STAGE_ENVIRONMENT;
    if (!isDemoName(name)) return new Response(null, { status: 503 });
    const origins = environmentOrigins(name);
    const { origin } = new URL(request.url);
    const serve = (
      [
        origins.PUBLIC_WEB_ORIGIN,
        origins.PUBLIC_CAST_ORIGIN,
        origins.PUBLIC_ASSETS_ORIGIN,
      ] as string[]
    ).includes(origin)
      ? serveApp
      : serveRunner;
    return stamped(await serve(request, bindings, ctx), name);
  },
} satisfies ExportedHandler<Env>;
