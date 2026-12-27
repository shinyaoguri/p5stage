/**
 * 利用者が持つコレクション (#1526)。本物の API と D1 の移行で、誰が書け、誰に何が見えるかを
 * 確かめる。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COLLECTION_ITEMS_MAX } from "../src/lib/collections/collection";
import {
  countPublicCollections,
  getUserCollection,
  listCollectionSketches,
  listUserCollections,
} from "../src/lib/collections/store";
import { CREATION_LIMITS } from "../src/lib/limits/creation";
import * as phases from "../src/lib/release/stages";
import { POST as create } from "../src/pages/api/collections/index";
import {
  DELETE as erase,
  PATCH as change,
} from "../src/pages/api/collections/[id]/index";
import { POST as add } from "../src/pages/api/collections/[id]/sketches";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () =>
    viewer
      ? { user: { id: viewer, login: viewer === 1 ? "alice" : "bob" } }
      : null,
}));

const ALICE = 1;
const BOB = 2;
const id16 = (name: string) => name.padEnd(16, "0");
const MINE = id16("mine");
const MINE_UNLISTED = id16("mineUnlisted");
const MINE_UNSAVED = id16("mineUnsaved");
const THEIRS = id16("theirs");
const THEIRS_UNLISTED = id16("theirsUnlisted");

let sql: ReturnType<typeof migratedSqlite>;
let DB: D1Database;
beforeEach(() => {
  viewer = ALICE;
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at)
     VALUES (${ALICE},'alice',1,1),(${BOB},'bob',1,1)`
  );
  for (const [id, owner, visibility, revision] of [
    [MINE, ALICE, "public", "r1"],
    [MINE_UNLISTED, ALICE, "unlisted", "r1"],
    [MINE_UNSAVED, ALICE, "unlisted", null],
    [THEIRS, BOB, "public", "r1"],
    [THEIRS_UNLISTED, BOB, "unlisted", "r1"],
  ] as const) {
    sql
      .prepare(
        `INSERT INTO sketches (id, owner_id, title, visibility, gist_id,
           current_revision, published_revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`
      )
      .run(id, owner, id, visibility, `gist-${id}`, revision, revision);
  }
  DB = asD1(sql);
  Object.assign(env, environmentOrigins("production"), { DB });
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

async function call(
  handler: APIRoute,
  method: string,
  { id, body, origin }: { id?: string; body?: unknown; origin?: string } = {}
) {
  const url = new URL("/api/collections", String(env.PUBLIC_WEB_ORIGIN));
  const response = (await handler({
    request: new Request(url, {
      method,
      headers: {
        Origin: origin ?? url.origin,
        "Content-Type": "application/json",
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
    url,
    params: { id },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  const text = await response.text();
  return {
    status: response.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

async function made(title = "はじめての p5.js"): Promise<string> {
  const { status, body } = await call(create, "POST", { body: { title } });
  expect(status).toBe(201);
  return String(body.id);
}
const put = (id: string, ...sketches: string[]) =>
  call(add, "POST", { id, body: { sketches } });
const patch = (id: string, body: object) => call(change, "PATCH", { id, body });
const seen = async (id: string, by: number | null) =>
  (await listCollectionSketches(DB, id, by)).map((sketch) => sketch.id);

describe("作る・書き換える・消す", () => {
  it("作った直後は限定公開で、本人の一覧にだけ出る", async () => {
    const id = await made("  並べて\n読む ");
    expect(await getUserCollection(DB, id)).toMatchObject({
      title: "並べて 読む",
      description: "",
      visibility: "unlisted",
      ownerLogin: "alice",
    });
    expect(await listUserCollections(DB, ALICE, ALICE, 4)).toHaveLength(1);
    expect(await listUserCollections(DB, ALICE, BOB, 4)).toEqual([]);
    expect(await countPublicCollections(DB, ALICE)).toBe(0);
  });

  it("送った項目だけが変わる", async () => {
    const id = await made();
    expect((await patch(id, { description: "説明" })).status).toBe(204);
    expect((await patch(id, { visibility: "public" })).status).toBe(204);
    expect(await getUserCollection(DB, id)).toMatchObject({
      title: "はじめての p5.js",
      description: "説明",
      visibility: "public",
    });
    // 空の説明へ戻せる。
    await patch(id, { description: "" });
    expect((await getUserCollection(DB, id))?.description).toBe("");
    expect(await countPublicCollections(DB, ALICE)).toBe(1);
  });

  it.each([
    [{ title: " " }],
    [{ visibility: "members" }],
    [{ order: [MINE, MINE] }],
    [{ remove: ["x"] }],
    [[]],
  ])("受け取れない値は 400 (%j)", async (body) => {
    const id = await made();
    expect((await patch(id, body)).status).toBe(400);
  });

  it("持ち主だけが変えられ、他人には有るとも言わない", async () => {
    const id = await made();
    await put(id, MINE);
    viewer = BOB;
    const answers = [
      await patch(id, { title: "横取り", remove: [MINE], order: [] }),
      await put(id, THEIRS),
      await call(erase, "DELETE", { id }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([404, 404, 404]);
    expect((await getUserCollection(DB, id))?.title).toBe("はじめての p5.js");
    expect(await seen(id, ALICE)).toEqual([MINE]);
    viewer = 0;
    expect((await patch(id, { title: "x" })).status).toBe(401);
  });

  it("別のサイトからの書き込みと、まだ出していない環境では断る", async () => {
    const id = await made();
    expect(
      (await call(erase, "DELETE", { id, origin: "https://evil.example" }))
        .status
    ).toBe(403);
    vi.mocked(phases.phaseOf).mockReturnValue("dev");
    expect((await patch(id, { title: "x" })).status).toBe(403);
  });

  it("消しても作品は残る", async () => {
    const id = await made();
    await put(id, MINE);
    expect((await call(erase, "DELETE", { id })).status).toBe(204);
    expect(await getUserCollection(DB, id)).toBeNull();
    expect(
      sql.prepare("SELECT COUNT(*) AS n FROM user_collection_items").get()
    ).toEqual({ n: 0 });
    expect(
      sql.prepare("SELECT id FROM sketches WHERE id = ?").get(MINE)
    ).toBeDefined();
  });

  it("上限まで作ると断る", async () => {
    sql.exec(
      `INSERT INTO user_collections (id, owner_id, title, created_at, updated_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${CREATION_LIMITS.userCollection})
       SELECT 'c' || i, ${ALICE}, 't', 1, 1 FROM n`
    );
    expect(
      (await call(create, "POST", { body: { title: "もう 1 つ" } })).status
    ).toBe(409);
  });
});

describe("作品を置く", () => {
  it("選んだ順に末尾へ足し、もう一度足しても位置は変わらない", async () => {
    const id = await made();
    expect((await put(id, THEIRS, MINE)).status).toBe(204);
    expect((await put(id, THEIRS, MINE_UNLISTED)).status).toBe(204);
    expect(await seen(id, ALICE)).toEqual([THEIRS, MINE, MINE_UNLISTED]);
  });

  it("作品ページの URL を貼って足せる", async () => {
    const id = await made();
    const reference = `${env.PUBLIC_WEB_ORIGIN}/ja/@bob/${THEIRS}`;
    expect((await call(add, "POST", { id, body: { reference } })).status).toBe(
      204
    );
    expect(await seen(id, null)).toEqual([THEIRS]);
  });

  it.each([
    ["他人の限定公開", THEIRS_UNLISTED],
    ["未保存", MINE_UNSAVED],
    ["無い作品", id16("nothing")],
  ])("%s は置けず、一緒に選んだ作品も足さない", async (_name, sketch) => {
    const id = await made();
    expect((await put(id, MINE, sketch)).status).toBe(409);
    expect(await seen(id, ALICE)).toEqual([]);
  });

  it("並べ替えて外せる。送らなかった作品は後ろに残る", async () => {
    const id = await made();
    await put(id, MINE, THEIRS, MINE_UNLISTED);
    await patch(id, { order: [MINE_UNLISTED, MINE] });
    expect(await seen(id, ALICE)).toEqual([MINE_UNLISTED, MINE, THEIRS]);
    await patch(id, { order: [THEIRS, MINE_UNLISTED], remove: [MINE] });
    expect(await seen(id, ALICE)).toEqual([THEIRS, MINE_UNLISTED]);
  });

  it("置ける数を超えたら断る", async () => {
    const id = await made();
    sql.exec(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, current_revision,
         published_revision, created_at, updated_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${COLLECTION_ITEMS_MAX})
       SELECT 'full' || i, ${ALICE}, 't', 'public', 'g' || i, 'r', 'r', 1, 1 FROM n;
       INSERT INTO user_collection_items (collection_id, sketch_id, position, added_at, added_revision)
       SELECT '${id}', id, 0, 1, 'r' FROM sketches WHERE id LIKE 'full%'`
    );
    expect((await put(id, MINE)).status).toBe(409);
  });
});

describe("見える作品", () => {
  it("自分の限定公開は、限定公開のコレクションでだけ他人に見える", async () => {
    const id = await made();
    await put(id, MINE, MINE_UNLISTED);
    expect(await seen(id, null)).toEqual([MINE, MINE_UNLISTED]);
    await patch(id, { visibility: "public" });
    expect(await seen(id, BOB)).toEqual([MINE]);
    expect(await seen(id, ALICE)).toEqual([MINE, MINE_UNLISTED]);
    // 一覧の件数と縮小画も同じ線引き。
    const [theirs] = await listUserCollections(DB, ALICE, BOB, 1);
    expect([theirs?.count, theirs?.first.length]).toEqual([1, 1]);
    const [own] = await listUserCollections(DB, ALICE, ALICE, 1);
    expect([own?.count, own?.first.length]).toEqual([2, 1]);
  });

  it.each([
    ["限定公開に戻した", "visibility = 'unlisted'"],
    ["消した", "deleted_at = 5"],
    ["運営が止めた", "moderation_hold = 'hidden'"],
    ["Gist が消えた", "gist_deleted_at = 5"],
  ])("置いた後に作者が%s作品は、誰にも出さない", async (_name, set) => {
    const id = await made();
    await put(id, THEIRS);
    sql.exec(`UPDATE sketches SET ${set} WHERE id = '${THEIRS}'`);
    expect(await seen(id, ALICE)).toEqual([]);
    expect(await seen(id, null)).toEqual([]);
  });
});
