/**
 * 止まった Gist の同期を再開するエンドポイント (`POST /api/sketches/[id]/sync` — #1219)。
 *
 * 解消そのものは `gist-resolve*.test.ts` が見る。ここは、作者だけが使えること、断ったときに何も
 * 書き換えないこと、足した版を配信へ進めて作者の送り手を急ぎで起こすことを、実物のハンドラで確かめる。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stopSync } from "../src/lib/sketches/gist-outbox";

import {
  ALICE,
  GIST,
  js,
  SKETCH,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

const env = vi.hoisted((): Record<string, unknown> => ({}));
const viewer = vi.hoisted((): { id: number | null } => ({ id: null }));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "http://127.0.0.1:9", web: "", git: "" }),
  currentSession: async () =>
    viewer.id === null
      ? null
      : {
          user: { id: viewer.id, login: "viewer", avatarUrl: null },
          token: "token",
        },
}));

let bench: SyncBench;
/** 作者の送り手を起こした呼び出し (作者・急ぎか)。 */
let woken: [number, boolean][];
let logs: string[];

beforeEach(async () => {
  bench = await syncBench();
  woken = [];
  logs = [];
  viewer.id = ALICE;
  Object.assign(env, environmentOrigins("production"), {
    DB: bench.db,
    CONTENT: bench.bucket,
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null) }),
    },
    GIST_SYNC_QUEUE: {
      idFromName: (name: string) => name,
      get: () => ({
        wake: async (userId: number, urgent: boolean) => {
          woken.push([userId, urgent]);
          return { signedOut: false };
        },
      }),
    },
  });
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    logs.push(line);
  });
});
afterEach(() => {
  bench.dispose();
  for (const key of Object.keys(env)) delete env[key];
});

async function post(
  body: unknown,
  { id = SKETCH, origin }: { id?: string; origin?: string } = {}
) {
  const { POST } =
    (await import("../src/pages/api/sketches/[id]/sync")) as unknown as {
      POST: APIRoute;
    };
  const url = new URL(
    `/api/sketches/${id}/sync`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const request = new Request(url, {
    method: "POST",
    headers: {
      Origin: origin ?? url.origin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const response = (await POST({
    request,
    url,
    params: { id },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  const text = await response.text();
  const { error, message } = (text === "" ? {} : JSON.parse(text)) as {
    error?: string;
    message?: string;
  };
  return { status: response.status, error, message };
}

/** 同じファイルを両側で変えて止める。画面が見せる先端と版を返す。 */
async function conflict() {
  await bench.save(js("// P5STAGE\n"));
  bench.gist.edit({ "sketch.js": "// GITHUB\n" });
  await bench.step();
  const { tip, revision } = await bench.open();
  return { tip, revision };
}

const currentRevision = () =>
  bench.rows<{ current_revision: string }>(
    "SELECT current_revision FROM sketches"
  )[0]?.current_revision;

describe("POST /api/sketches/[id]/sync", () => {
  it("選んだ結果の版へ配信を進め、作者の送り手を急ぎで起こす", async () => {
    const shown = await conflict();
    const choices = { "sketch.js": "github" };
    expect(await post({ ...shown, choices })).toMatchObject({ status: 204 });
    expect(woken).toEqual([[ALICE, true]]);
    expect((await bench.step()).kind).toBe("synced");
    expect(currentRevision()).toBe(bench.gist.tip());
    expect(logs).toContain(
      `gist-sync-resolved ${JSON.stringify({
        userId: ALICE,
        gistId: GIST,
        revisions: 1,
        added: true,
      })}`
    );
  });

  it("選ぶものが無い止まり方なら、控えのまま再開する", async () => {
    const saved = await bench.save(js("// 1\n"));
    await stopSync(bench.db, GIST, "rejected", bench.base, Date.now());
    expect(
      await post({ tip: null, revision: null, choices: {} })
    ).toMatchObject({ status: 204 });
    expect(woken).toEqual([[ALICE, true]]);
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.tip()).toBe(saved);
  });

  it.each([
    ["作者以外", ALICE + 1, 404, "not_found"],
    ["ログインしていない人", null, 401, "unauthorized"],
  ])("%s は再開できず、何も変わらない", async (_, id, status, error) => {
    const shown = await conflict();
    const before = bench.snapshot();
    viewer.id = id;
    expect(
      await post({ ...shown, choices: { "sketch.js": "github" } })
    ).toMatchObject({ status, error });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("無い作品・ほかのサイトからの要求・規約に同意していない作者も断る", async () => {
    const shown = await conflict();
    const before = bench.snapshot();
    const body = { ...shown, choices: { "sketch.js": "github" } };
    expect(await post(body, { id: "x".repeat(16) })).toMatchObject({
      status: 404,
    });
    expect(await post(body, { origin: "https://evil.example" })).toMatchObject({
      status: 403,
    });
    env.TERMS_VERSION = "2026-12-01";
    expect(await post(body)).toMatchObject({
      status: 403,
      error: "terms_required",
    });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("開いた後に Gist が動いていたら 409、選び残しは 400 で、何も変わらない", async () => {
    const shown = await conflict();
    expect(await post({ ...shown, choices: {} })).toMatchObject({
      status: 400,
      error: "sync_unchosen",
      message: expect.stringContaining("sketch.js") as unknown,
    });
    bench.gist.edit({ "sketch.js": "// GITHUB_AGAIN\n" });
    const before = bench.snapshot();
    expect(
      await post({ ...shown, choices: { "sketch.js": "p5stage" } })
    ).toMatchObject({ status: 409, error: "sync_moved" });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("Gist が消えた作品は断る", async () => {
    const shown = await conflict();
    bench.sqlite.exec("UPDATE sketches SET gist_deleted_at = 1");
    expect(
      await post({ ...shown, choices: { "sketch.js": "github" } })
    ).toMatchObject({ status: 409, error: "gist_deleted" });
  });

  it.each([
    ["本文が無い", null],
    ["版の ID でない", { tip: "x", revision: "x", choices: {} }],
    ["片方だけ", { tip: "a".repeat(40), revision: null, choices: {} }],
    ["知らない側", { tip: null, revision: null, choices: { a: "both" } }],
  ])("形の違う要求 (%s) は 400", async (_, body) => {
    expect(await post(body)).toMatchObject({
      status: 400,
      error: "invalid_body",
    });
  });
});
