/**
 * Beta では、消すと戻せない操作を受け付けない (#1235 / ADR 1214)。
 *
 * Beta は本番と同じデータを、少し新しい版で扱う。書き込む API を足して分類を書き忘れると、下の
 * 「すべて表にある」が落ちる。振り分けは実物の middleware を通す。
 */

import { readdirSync, readFileSync } from "node:fs";

import { environmentOrigins, type Environment } from "@p5stage/shared";
import type { MiddlewareNext } from "astro";
import { describe, expect, it, vi } from "vitest";

import { clientSecretName } from "../src/lib/http/environment";
import { API_WRITES } from "../src/lib/release/beta-writes";
import * as stages from "../src/lib/release/stages";
import { isFeature } from "../src/lib/release/stages";
import { onRequest } from "../src/middleware";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
vi.mock("astro:middleware", () => ({
  defineMiddleware: (handler: unknown) => handler,
}));

const PAGES = new URL("../src/pages/", import.meta.url);

/** `src/pages` にある、書き込むハンドラ (`POST /api/sketches/[id]` の形)。 */
function writeHandlers(): string[] {
  return readdirSync(PAGES, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => {
      const route = "/" + file.replace(/\.ts$/, "").replace(/\/index$/, "");
      const source = readFileSync(new URL(encodeURI(file), PAGES), "utf8");
      // 名前だけの再 export (`export { POST } from`) も拾う。
      return ["POST", "PUT", "PATCH", "DELETE", "ALL"]
        .filter((method) =>
          new RegExp(
            `^export (?:(?:const|(?:async )?function) ${method}\\b|\\{[^}]*\\b${method}\\b)`,
            "m"
          ).test(source)
        )
        .map((method) => `${method} ${route}`);
    })
    .sort();
}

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

/** middleware を通す。`reached` は API へ渡ったか。 */
async function send(
  web: string,
  method: string,
  route: string,
  origin: string = web
) {
  const url = new URL(route.replace(/\[\w+\]/g, "x"), web);
  const request = new Request(url, { method, headers: { Origin: origin } });
  let reached = false;
  const next: MiddlewareNext = async () => {
    reached = true;
    return new Response("ok");
  };
  const response = (await onRequest(
    { request, url, locals: {}, routePattern: route } as unknown as Parameters<
      typeof onRequest
    >[0],
    next
  )) as Response;
  return { response, reached };
}

const PRODUCTION_ONLY = [
  "DELETE /api/assets/[sha256]",
  "DELETE /api/research/log",
  "DELETE /api/sketches/[id]",
];
/** 同じく戻せないが、その機能が本番に無いあいだは Beta で受け付けるもの (#1168)。 */
const WITH_FEATURE = [
  "DELETE /api/collections/[id]",
  "DELETE /api/studios/[id]",
  "DELETE /api/studios/[id]/collections/[cid]",
  "DELETE /api/studios/[id]/collections/[cid]/entries/[sketchId]",
  "DELETE /api/studios/[id]/feedback/[feedbackId]",
  "DELETE /api/studios/[id]/members/[userId]",
];

const split = (key: string) => key.split(" ") as [string, string];

describe("書き込む API の分類", () => {
  it("ハンドラがすべて表にあり、表に無くなった API が残っていない", () => {
    expect(Object.keys(API_WRITES).sort()).toEqual(writeHandlers());
  });

  it("本番だけで受け付けるのは、消すと同じ画面から戻せない操作", () => {
    const keys = Object.keys(API_WRITES).sort();
    expect(keys.filter((key) => API_WRITES[key] === "production")).toEqual(
      PRODUCTION_ONLY
    );
    expect(keys.filter((key) => isFeature(API_WRITES[key]!))).toEqual(
      WITH_FEATURE
    );
  });
});

describe("Beta の本体は", () => {
  it.each(PRODUCTION_ONLY)("%s を API へ渡さずに断る", async (key) => {
    const { PUBLIC_WEB_ORIGIN: web } = setup("beta");
    const { response, reached } = await send(web, ...split(key));
    expect(reached).toBe(false);
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      error: "production_only",
      message: expect.stringContaining("本番"),
    });
  });

  it("本番に無い機能の戻せない操作は通し、本番に出したら断る (#1168)", async () => {
    const { PUBLIC_WEB_ORIGIN: web } = setup("beta");
    const phase = vi.spyOn(stages, "phaseOf");
    for (const [released, reached] of [
      ["beta", true],
      ["production", false],
    ] as const) {
      phase.mockReturnValue(released);
      for (const key of WITH_FEATURE)
        expect((await send(web, ...split(key))).reached, key).toBe(reached);
    }
    phase.mockRestore();
  });

  it("それ以外の書き込みと、読み出しは通す", async () => {
    const { PUBLIC_WEB_ORIGIN: web } = setup("beta");
    for (const key of Object.keys(API_WRITES))
      if (!PRODUCTION_ONLY.includes(key))
        expect((await send(web, ...split(key))).reached, key).toBe(true);
    for (const method of ["GET", "HEAD", "OPTIONS"])
      expect(
        (await send(web, method, "/api/sketches/[id]")).reached,
        method
      ).toBe(true);
  });

  it("表に無い書き込みは断る", async () => {
    const { PUBLIC_WEB_ORIGIN: web } = setup("beta");
    for (const [method, route] of [
      ["POST", "/api/not-listed"],
      ["DELETE", "/api/sketches/[id]/files"],
    ] as const) {
      const { response, reached } = await send(web, method, route);
      expect(reached, route).toBe(false);
      expect(response.status, route).toBe(403);
    }
  });

  it("Cast から来ても断り、理由を Cast の画面が読める", async () => {
    const { PUBLIC_WEB_ORIGIN: web, PUBLIC_CAST_ORIGIN: cast } = setup("beta");
    const { response, reached } = await send(
      web,
      "DELETE",
      "/api/sketches/[id]",
      cast
    );
    expect(reached).toBe(false);
    expect(response.status).toBe(403);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(cast);
  });
});

it.each(["production", "dev"] as const)(
  "%s では、どの書き込みも API へ渡す",
  async (name) => {
    const { PUBLIC_WEB_ORIGIN: web } = setup(name);
    for (const key of [...Object.keys(API_WRITES), "POST /api/not-listed"])
      expect((await send(web, ...split(key))).reached, key).toBe(true);
  }
);
