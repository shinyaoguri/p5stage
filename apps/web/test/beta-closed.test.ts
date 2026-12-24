/** Beta を閉じたとき、画面は本番の同じパスへ送り、API は断る (#1236)。実物の middleware を通す。 */

import { environmentOrigins, type Environment } from "@p5stage/shared";
import type { MiddlewareNext } from "astro";
import { beforeEach, expect, it, vi } from "vitest";

import { clientSecretName } from "../src/lib/http/environment";
import { onRequest } from "../src/middleware";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
vi.mock("astro:middleware", () => ({
  defineMiddleware: (handler: unknown) => handler,
}));

const beta = environmentOrigins("beta");
function setup(name: Environment, closed?: string) {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, environmentOrigins(name), {
    GITHUB_CLIENT_ID: "test-client",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  if (name !== "production") env.P5STAGE_ENVIRONMENT = name;
  if (closed !== undefined) env.BETA_CLOSED = closed;
  env[clientSecretName(env.P5STAGE_ENVIRONMENT)] = "dummy";
}
async function serve(href: string, init: RequestInit = {}) {
  const url = new URL(href);
  const rendered: string[] = [];
  const locals = {} as App.Locals;
  const next: MiddlewareNext = async (path) => {
    rendered.push(typeof path === "string" ? path : url.pathname);
    return new Response("ok");
  };
  const response = (await onRequest(
    {
      request: new Request(url, init),
      url,
      locals,
      routePattern: url.pathname,
    } as unknown as Parameters<typeof onRequest>[0],
    next
  )) as Response;
  return { response, rendered, locals };
}
beforeEach(() => setup("beta", "true"));

it.each([
  [beta.PUBLIC_WEB_ORIGIN, "/", "https://p5stage.org/"],
  [
    beta.PUBLIC_WEB_ORIGIN,
    "/@a/b?tab=1&q=%E3%81%82",
    "https://p5stage.org/@a/b?tab=1&q=%E3%81%82",
  ],
  // `//` で始まるパスでも、別のサイトへは送らない。
  [
    beta.PUBLIC_WEB_ORIGIN,
    "//evil.example/x",
    "https://p5stage.org//evil.example/x",
  ],
  [beta.PUBLIC_WEB_ORIGIN, "/edit/reopen", "https://p5stage.org/edit/reopen"],
  [beta.PUBLIC_CAST_ORIGIN, "/edit?s=1", "https://cast.p5stage.org/edit?s=1"],
])("%s%s は本番の同じ画面へ送る", async (origin, path, target) => {
  for (const method of ["GET", "HEAD"]) {
    const { response, rendered } = await serve(origin + path, { method });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(target);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(rendered).toEqual([]);
  }
});

it("API と書き込みは、読めるだけの理由を付けて断る", async () => {
  for (const [method, path] of [
    ["GET", "/api/auth/session"],
    ["PUT", "/api/sketches/x/files"],
    ["POST", "/edit"],
  ] as const) {
    const { response, rendered } = await serve(beta.PUBLIC_WEB_ORIGIN + path, {
      method,
    });
    expect(response.status, path).toBe(503);
    expect(await response.json()).toMatchObject({ error: "beta_closed" });
    expect(rendered).toEqual([]);
  }
});

it("エディタでは、下書きを取り出す画面を出す", async () => {
  const { rendered, locals } = await serve(
    beta.PUBLIC_WEB_ORIGIN + "/edit?sketch=x"
  );
  expect(rendered).toEqual(["/beta-closed"]);
  expect(locals.betaClosed).toBe(true);
});

it("素材のホストは転送しない", async () => {
  const { response } = await serve(beta.PUBLIC_ASSETS_ORIGIN + "/a/x/y.png");
  expect(response.status).toBe(404);
});

it("閉じていない Beta と、設定が紛れ込んだ本番・Dev は、いつもどおり答える", async () => {
  for (const [name, closed] of [
    ["beta", "false"],
    ["beta", undefined],
    ["production", "true"],
    ["dev", "true"],
  ] as const) {
    setup(name, closed);
    const { rendered } = await serve(
      environmentOrigins(name).PUBLIC_WEB_ORIGIN + "/api/sketches/live"
    );
    expect(rendered, `${name} ${closed}`).toEqual(["/api/sketches/live"]);
  }
});
