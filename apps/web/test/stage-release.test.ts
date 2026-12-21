import { environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import { editorPage } from "../src/lib/stages/editor-page";
import { createStage } from "../src/lib/stages/store";
import { GET as list, POST as create } from "../src/pages/api/stages/index";
import { GET as read, PUT as save } from "../src/pages/api/stages/[id]/index";
import { POST as upload } from "../src/pages/api/stages/models";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
let viewer = 1;
vi.mock("../src/lib/session/context", () => ({
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));
let sql: ReturnType<typeof migratedSqlite>;
let id: string;
beforeEach(async () => {
  viewer = 1;
  sql = migratedSqlite();
  sql.exec(
    "INSERT INTO users (id,login,created_at,updated_at) VALUES (1,'alice',1,1),(2,'bob',1,1)"
  );
  const DB = asD1(sql);
  Object.assign(env, environmentOrigins("production"), {
    DB,
    DEVELOPER_GITHUB_IDS: "1",
  });
  ({ id } = await createStage(DB, 1, {
    name: "展示室",
    visibility: "unlisted",
    scene: { solids: [], projectors: [], seat: [0, 0, 0] },
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});
function route(method = "GET", query = "") {
  const url = new URL(
    "/api/stages/" + id + query,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const request = new Request(url, {
    method,
    headers: { Origin: url.origin },
    body: method === "GET" ? null : "{}",
  });
  return { request, url, params: { id } } as unknown as Parameters<
    typeof read
  >[0];
}

it("制作を先行公開に戻した本番は開発者も書き込めず、限定公開の閲覧と本人の退避を保つ", async () => {
  vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
    feature === "stageEditing" ? "beta" : "production"
  );
  for (const [key, copy] of [
    [null, false],
    [id, true],
    [id, false],
  ] as const)
    expect((await editorPage(route().request, key, copy)).status).toBe(403);
  for (const response of [
    await create(route("POST")),
    await save(route("PUT")),
    await upload(route("POST")),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "stage_unavailable" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
  expect(
    (await read(route("GET", "?download"))).headers.get("Content-Disposition")
  ).toContain("attachment");
  viewer = 0;
  expect((await read(route())).status).toBe(200);
  expect((await read(route("GET", "?download"))).status).toBe(404);
  expect((await create(route("POST"))).status).toBe(401);
});

it("Dev の指定を外れたら一覧・他作・複製は不可、自作だけは読める", async () => {
  Object.assign(env, environmentOrigins("dev"), {
    P5STAGE_ENVIRONMENT: "dev",
    GITHUB_CLIENT_ID: "client",
    DEV_GITHUB_CLIENT_SECRET: "dummy",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  expect((await editorPage(route().request, id, false)).status).toBe(200);
  env.DEVELOPER_GITHUB_IDS = "3";
  expect((await list(route())).status).toBe(404);
  expect((await read(route())).status).toBe(200);
  expect((await editorPage(route().request, id, true)).status).toBe(403);
  viewer = 2;
  expect((await read(route())).status).toBe(404);
  expect((await read(route("GET", "?download"))).status).toBe(404);
  expect((await editorPage(route().request, id, false)).stage).toBeNull();
});
