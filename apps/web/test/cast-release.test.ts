/**
 * Cast の公開判定と、環境をまたぐ要求の拒否 (#1203)。
 *
 * 本体の API・Cast の画面・ログインの戻り先が、同じ環境の Cast だけを相手にすることを、3 環境の
 * 総当たりで確かめる。振り分けは実物の middleware を通す。
 */

import { environmentOrigins, type Environment } from "@p5stage/shared";
import type { MiddlewareNext } from "astro";
import { afterEach, describe, expect, it, vi } from "vitest";

import { castEntryOrigin } from "../src/lib/cast/release";
import { rejectForeignOrigin } from "../src/lib/http/api";
import { clientSecretName } from "../src/lib/http/environment";
import * as phases from "../src/lib/release/stages";
import {
  RETURN_TO_COOKIE,
  decodeReturnToCookie,
  readCookie,
} from "../src/lib/session/cookie";
import { onRequest } from "../src/middleware";
import { GET as login } from "../src/pages/api/auth/login";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
vi.mock("astro:middleware", () => ({
  defineMiddleware: (handler: unknown) => handler,
}));

const environments = ["dev", "beta", "production"] as const;

function setup(name: Environment) {
  for (const key of Object.keys(env)) delete env[key];
  const origins = environmentOrigins(name);
  Object.assign(env, origins, {
    GITHUB_CLIENT_ID: "test-client",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  if (name !== "production") env.P5STAGE_ENVIRONMENT = name;
  env[clientSecretName(env.P5STAGE_ENVIRONMENT)] = "dummy";
  return origins;
}

function castPhase(phase: Environment) {
  vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
    feature === "castPerforming" ? phase : "production"
  );
}

afterEach(() => vi.restoreAllMocks());

/** middleware を通す。`rendered` はページか API へ渡ったパス (渡らなければ空)。 */
async function serve(url: string, init: RequestInit = {}) {
  const request = new Request(url, init);
  const rendered: string[] = [];
  const locals = {} as App.Locals;
  const next: MiddlewareNext = async (path) => {
    rendered.push(typeof path === "string" ? path : new URL(url).pathname);
    return new Response("ok", { headers: { "Cache-Control": "public" } });
  };
  const response = (await onRequest(
    {
      request,
      url: new URL(url),
      locals,
      // Beta の書き込みは経路で判定する (`lib/release/beta-writes.ts`)。
      routePattern: new URL(url).pathname.replace("/stages/x", "/stages/[id]"),
    } as unknown as Parameters<typeof onRequest>[0],
    next
  )) as Response;
  return { response, rendered, locals };
}

describe.each(environments)("%s の本体は", (name) => {
  it.each(environments)(
    "%s の Cast からの要求を、同じ環境のときだけ受ける",
    async (from) => {
      const { PUBLIC_WEB_ORIGIN: web } = setup(name);
      const cast = environmentOrigins(from).PUBLIC_CAST_ORIGIN;
      const same = from === name;
      const headers = { Origin: cast, "Sec-Fetch-Site": "same-site" };

      for (const method of ["GET", "OPTIONS"]) {
        const { response } = await serve(web + "/api/stages/x", {
          method,
          headers,
        });
        expect(
          response.headers.get("Access-Control-Allow-Origin"),
          method
        ).toBe(same ? cast : null);
        expect(
          response.headers.get("Access-Control-Allow-Credentials"),
          method
        ).toBe(same ? "true" : null);
      }

      const url = new URL(web + "/api/stages");
      const write = new Request(url, { method: "POST", headers });
      expect(rejectForeignOrigin(write, url)?.status).toBe(
        same ? undefined : 403
      );

      const start = new URL(web + "/api/auth/login");
      start.searchParams.set("next", cast + "/?stage=x");
      const response = await login({ url: start } as unknown as Parameters<
        typeof login
      >[0]);
      const cookies = response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";", 1)[0])
        .join("; ");
      const next = readCookie(cookies, RETURN_TO_COOKIE);
      expect(next ? decodeReturnToCookie(next) : null).toBe(
        same ? cast + "/?stage=x" : null
      );
    }
  );

  it("自環境の実行環境と素材の配信元も、Cast の代わりにしない", async () => {
    const origins = setup(name);
    const key = "xj4bnp4pahh6uqkbidpf3lrcem";
    for (const origin of [
      origins.PUBLIC_PREVIEW_ORIGIN,
      origins.PUBLIC_ASSETS_ORIGIN,
      origins.PUBLIC_SKETCH_ORIGIN_TEMPLATE.replace("{key}", key),
      origins.PUBLIC_CAST_RUN_ORIGIN_TEMPLATE.replace("{key}", key),
    ]) {
      const { response } = await serve(
        origins.PUBLIC_WEB_ORIGIN + "/api/stages/x",
        { headers: { Origin: origin } }
      );
      expect(
        response.headers.get("Access-Control-Allow-Origin"),
        origin
      ).toBeNull();
    }
  });
});

describe.each([
  ["dev", ["dev", "beta", "production"]],
  ["beta", ["beta", "production"]],
  ["production", ["production"]],
] as const)("%s の Cast は、段階が届くときだけ開く", (name, opening) => {
  it.each(environments)("%s の段階", async (phase) => {
    const origins = setup(name);
    const web = origins.PUBLIC_WEB_ORIGIN;
    const cast = origins.PUBLIC_CAST_ORIGIN;
    castPhase(phase);
    const open = (opening as readonly Environment[]).includes(phase);

    // 画面。閉じていれば、これから足す画面 (出力窓など) も含めて案内だけを返す。選んでいたステージは
    // Beta への案内に引き継ぐ (#1168)。
    for (const path of ["/", "/output?x=1"]) {
      const page = await serve(cast + path);
      expect(page.response.status, path).toBe(open ? 200 : 403);
      expect(page.rendered, path).toEqual([
        "/cast" + (open ? path : path.replace("output", "")),
      ]);
      expect(page.locals.castClosed, path).toBe(open ? undefined : true);
      expect(page.response.headers.get("Cache-Control"), path).toBe(
        open ? "public" : "private, no-store"
      );
    }

    // Cast からの API。断る理由を Cast の画面が読める形で返し、ハンドラへは渡さない。
    const headers = { Origin: cast, "Sec-Fetch-Site": "same-site" };
    for (const method of ["GET", "PUT"]) {
      const { response, rendered } = await serve(web + "/api/stages/x", {
        method,
        headers,
      });
      expect(response.status, method).toBe(open ? 200 : 403);
      expect(rendered, method).toHaveLength(open ? 1 : 0);
      expect(response.headers.get("Access-Control-Allow-Origin"), method).toBe(
        cast
      );
      if (open) continue;
      expect(response.headers.get("Cache-Control"), method).toBe("no-store");
      expect(await response.json()).toMatchObject({
        error: "cast_unavailable",
      });
    }

    // 段階によらず残すもの。preflight は可否だけを答える。
    for (const [path, method, status] of [
      ["/api/auth/session", "GET", 200],
      ["/api/auth/logout", "POST", 200],
      ["/api/stages/x", "OPTIONS", 204],
    ] as const) {
      const { response } = await serve(web + path, { method, headers });
      expect(response.status, path).toBe(status);
    }

    // 本体から同じ API を呼ぶ人と、本体に出す入口。
    const own = await serve(web + "/api/stages/x", {
      headers: { Origin: web },
    });
    expect(own.response.status).toBe(200);
    expect(castEntryOrigin(new Request(web + "/stages/x"))).toBe(
      open ? cast : null
    );
  });
});

it("Cast を閉じても、本体のページの共有キャッシュは切らない", async () => {
  const { PUBLIC_WEB_ORIGIN: web } = setup("production");
  vi.stubGlobal("caches", { default: {} });
  castPhase("dev");
  const { response } = await serve(web + "/explore");
  vi.unstubAllGlobals();
  expect(response.headers.get("Cache-Control")).toBe("public");
});

it("環境と接続先が食い違えば、Cast を開かない", async () => {
  const { PUBLIC_CAST_ORIGIN: cast } = setup("dev");
  for (const change of [
    { PUBLIC_CAST_RUN_ORIGIN_TEMPLATE: "https://c-{key}.p5stage.org" },
    { PUBLIC_ASSETS_ORIGIN: "https://assets-beta.p5stage.org" },
    { PUBLIC_WEB_ORIGIN: "" },
    { P5STAGE_ENVIRONMENT: "unknown" },
  ]) {
    setup("dev");
    expect((await serve(cast + "/")).response.status).toBe(200);
    Object.assign(env, change);
    expect((await serve(cast + "/")).response.status).toBe(403);
  }
});
