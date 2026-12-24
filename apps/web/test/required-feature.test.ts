/**
 * 先行機能を使った作品とステージを、対応していない版が書き換えないこと (#1237 / ADR 1214)。
 * 実物のハンドラと D1 の文を通す。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import { featureOffered } from "../src/lib/release/required-feature";
import { resolveSketchContent } from "../src/lib/sketches/delivery";
import { createSketchFromGist, getSketch } from "../src/lib/sketches/store";
import { editorPage } from "../src/lib/stages/editor-page";
import { parseStage } from "../src/lib/stages/model";
import { createStage, getStage } from "../src/lib/stages/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "https://github.test", web: "" }),
  currentSession: async () => ({
    user: { id: 1, login: "alice", avatarUrl: null },
    token: "dummy",
  }),
  viewerIdOf: async () => 1,
}));

const SKETCH = "RequiredFeature1";
const GIST = "a".repeat(32);
const REVISION = "b".repeat(40);
const SCENE = {
  solids: [
    {
      code: "A",
      name: "箱",
      kind: "box",
      params: { w: 1, h: 1, d: 1 },
      pos: [0, 0, 0],
    },
  ],
  projectors: [
    {
      pos: [0, 2, 5],
      target: [0, 0, 0],
      width: 1920,
      height: 1080,
      throwRatio: 1.5,
      mount: "床置き",
    },
  ],
  seat: [0, 1, 5],
};

let sql: ReturnType<typeof migratedSqlite>;
let DB: D1Database;
let stage: string;
let github: ReturnType<typeof vi.fn>;

function serveAs(name: "production" | "beta") {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, environmentOrigins(name), { DB });
  // 中身を読みに行ったら気付けるよう、印を見る前の読み取りは失敗させる。
  env.CONTENT = {
    get: async () => {
      throw new Error("中身を読みに行った");
    },
  };
  if (name === "beta")
    Object.assign(env, {
      P5STAGE_ENVIRONMENT: "beta",
      GITHUB_CLIENT_ID: "client",
      GITHUB_CLIENT_SECRET: "dummy",
      PUBLIC_STATS_ORIGIN: "",
      PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
    });
}

function mark(feature: string | null) {
  sql.prepare("UPDATE sketches SET required_feature = ?").run(feature);
  sql.prepare("UPDATE stages SET required_feature = ?").run(feature);
}

beforeEach(async () => {
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at) VALUES (1,'alice',1,1);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, published_revision, created_at, updated_at)
       VALUES ('${SKETCH}', 1, '${GIST}', 't', 'public', '${REVISION}', '${REVISION}', 0, 0);`
  );
  DB = asD1(sql);
  serveAs("production");
  ({ id: stage } = await createStage(DB, 1, {
    ...parseStage({ name: "展示室", visibility: "unlisted", scene: SCENE }),
  }));
  // 先行公開中の機能がまだ無いので、ライブの視聴を Beta だけの機能に見立てる。
  vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
    feature === "liveViewing" ? "beta" : "production"
  );
  github = vi.fn(async () => {
    throw new Error("GitHub に届いた");
  });
  vi.stubGlobal("fetch", github);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

async function call(
  load: () => Promise<unknown>,
  method: "GET" | "POST" | "PUT",
  path: string,
  params: Record<string, string>,
  body: unknown = {}
) {
  const handler = ((await load()) as Record<string, APIRoute>)[method]!;
  const url = new URL(path, String(env.PUBLIC_WEB_ORIGIN));
  const request = new Request(url, {
    method,
    headers: { Origin: url.origin, "Content-Type": "application/json" },
    body: method === "GET" ? null : JSON.stringify(body),
  });
  return (await handler({
    request,
    url,
    params,
  } as unknown as Parameters<APIRoute>[0])) as Response;
}

const files = {
  "index.html": "<!doctype html>\n",
  "sketch.js": "// 本番で書いた\n",
};
const sketchCalls = {
  保存: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/files"),
      "PUT",
      `/api/sketches/${SKETCH}/files`,
      { id: SKETCH },
      { files, baseRevision: REVISION }
    ),
  エディタで開く: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/files"),
      "GET",
      `/api/sketches/${SKETCH}/files`,
      { id: SKETCH }
    ),
  派生: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/fork"),
      "POST",
      `/api/sketches/${SKETCH}/fork`,
      { id: SKETCH }
    ),
  作品名を中身へ書く: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/gist-title"),
      "POST",
      `/api/sketches/${SKETCH}/gist-title`,
      { id: SKETCH }
    ),
  同期の競合を解く: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/sync"),
      "POST",
      `/api/sketches/${SKETCH}/sync`,
      { id: SKETCH },
      { tip: null, revision: null, choices: {} }
    ),
  版の中身を読む: () =>
    call(
      () => import("../src/pages/api/sketches/[id]/revisions/[rev]"),
      "GET",
      `/api/sketches/${SKETCH}/revisions/${REVISION}`,
      { id: SKETCH, rev: REVISION }
    ),
};
const saveStage = (revision = 1) =>
  call(
    () => import("../src/pages/api/stages/[id]/index"),
    "PUT",
    `/api/stages/${stage}`,
    { id: stage },
    { name: "上書き", visibility: "unlisted", scene: SCENE, revision }
  );
const copyStage = () =>
  call(
    () => import("../src/pages/api/stages/index"),
    "POST",
    `/api/stages?from=${stage}`,
    {},
    { name: "複製", visibility: "unlisted", scene: SCENE }
  );
const readStage = (query = "") =>
  call(
    () => import("../src/pages/api/stages/[id]/index"),
    "GET",
    `/api/stages/${stage}${query}`,
    { id: stage }
  );

describe("印の判定", () => {
  it("印なしと、提供している機能は通す", () => {
    expect(featureOffered(null)).toBe(true);
    expect(featureOffered("stageViewing")).toBe(true);
    expect(featureOffered("liveViewing")).toBe(false);
    serveAs("beta");
    expect(featureOffered("liveViewing")).toBe(true);
  });

  it.each(["someFutureFeature", "", "toString", "__proto__"])(
    "知らない名前 %j は、どの環境でも断る",
    (name) => {
      expect(featureOffered(name)).toBe(false);
      serveAs("beta");
      expect(featureOffered(name)).toBe(false);
    }
  );
});

describe.each(["liveViewing", "someFutureFeature"])(
  "本番: %s の印が付いたもの",
  (feature) => {
    beforeEach(() => mark(feature));

    it.each(Object.entries(sketchCalls))(
      "作品は断り、何も書き換えない: %s",
      async (_name, send) => {
        const before = sql.prepare("SELECT * FROM sketches").all();
        const response = await send();
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          error: "needs_beta",
          message: expect.stringContaining("Beta") as unknown,
        });
        expect(sql.prepare("SELECT * FROM sketches").all()).toEqual(before);
        expect(github).not.toHaveBeenCalled();
      }
    );

    it("作品ページと上演には、中身の代わりに印を返す", async () => {
      const sketch = await getSketch(DB, SKETCH);
      expect(await resolveSketchContent(sketch!, 0)).toEqual({
        kind: "needs_beta",
      });
    });

    it("ステージは保存も複製もできず、中身が残る", async () => {
      const before = sql.prepare("SELECT * FROM stages").all();
      for (const send of [saveStage, copyStage, readStage]) {
        const response = await send();
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: "needs_beta" });
      }
      expect(sql.prepare("SELECT * FROM stages").all()).toEqual(before);
      const page = new Request(new URL("/", String(env.PUBLIC_WEB_ORIGIN)));
      expect((await editorPage(page, stage, false)).status).toBe(409);
      expect((await editorPage(page, stage, true)).status).toBe(409);
    });

    it("本人は、ステージの設定を手元に保存できる", async () => {
      expect((await readStage("?download")).status).toBe(200);
    });
  }
);

describe("Beta: 先行機能の印が付いたもの", () => {
  beforeEach(() => {
    mark("liveViewing");
    serveAs("beta");
  });

  it("ステージを保存・複製でき、印は写しにも残る", async () => {
    expect((await saveStage()).status).toBe(200);
    expect(await getStage(DB, stage)).toMatchObject({
      name: "上書き",
      requiredFeature: "liveViewing",
    });
    const copied = await copyStage();
    expect(copied.status).toBe(201);
    expect(await copied.json()).toMatchObject({
      name: "複製",
      requiredFeature: "liveViewing",
    });
  });

  it("作品の保存は印で断らない", async () => {
    const response = await sketchCalls["保存"]();
    expect(await response.json()).not.toMatchObject({ error: "needs_beta" });
  });

  it("派生した作品は、元の印を引き継ぐ", async () => {
    const child = await createSketchFromGist(
      DB,
      1,
      { title: "子", description: "", visibility: "unlisted" },
      "c".repeat(32),
      false,
      1,
      {
        sketchId: SKETCH,
        revision: REVISION,
        digest: "d",
        requiredFeature: "liveViewing",
      }
    );
    expect(child.requiredFeature).toBe("liveViewing");
    expect((await getSketch(DB, child.id))?.requiredFeature).toBe(
      "liveViewing"
    );
  });
});

it("一般公開に進めた機能の印は、データを直さなくても効かなくなる", async () => {
  mark("liveViewing");
  vi.mocked(phases.phaseOf).mockReturnValue("production");
  expect((await saveStage()).status).toBe(200);
});
