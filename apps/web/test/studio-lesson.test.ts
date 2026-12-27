/**
 * コレクションの教材を読みながら書き換える (#1425 / ADR 1425) の、サーバーの約束。
 *
 * - 並びの API は、コレクションのページで見える範囲だけを返し、コードを伏せたピックは返さない
 * - 初めて保存するときの `derivedFrom` は、見えている版だけを元にした系譜を付ける
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reopenPath, reopenTarget } from "../src/lib/sketches/reopen";
import { revisionKey } from "../src/lib/sketches/revision-store";
import {
  lessonFromUrl,
  lessonPath,
  lessonPosition,
  type Lesson,
  type LessonItem,
} from "../src/lib/studios/lesson";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const HOST = 1;
const MEMBER = 2;
const STUDIO = "StudioLesson0001";
const COLLECTION = "CollectLesson001";
const OPEN = "LessonOpen000001";
const HIDDEN = "LessonHidden0001";
const NEXT = "LessonNext000001";
const MINE = "LessonMine000001";
const sha = (letter: string) => letter.repeat(40);
const FILES = { "index.html": "<!doctype html>", "sketch.js": "// 元" };

const env = vi.hoisted((): Record<string, unknown> => ({}));
let viewer: number | null = MEMBER;
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  readOAuthConfig: () => ({ clientId: "id", clientSecret: "secret" }),
  githubOrigins: () => ({ api: "https://github.test", web: "" }),
  currentSession: async () =>
    viewer === null
      ? null
      : {
          user: { id: viewer, login: "viewer", avatarUrl: null },
          token: "dummy",
        },
  viewerIdOf: async () => viewer,
}));

let sql: ReturnType<typeof migratedSqlite>;
let bucket: Map<string, string>;

beforeEach(() => {
  viewer = MEMBER;
  sql = migratedSqlite();
  bucket = new Map();
  Object.assign(env, environmentOrigins("production"), {
    DB: asD1(sql),
    CONTENT: {
      put: async (key: string, value: string) => void bucket.set(key, value),
      get: async (key: string) => {
        const value = bucket.get(key);
        return value === undefined ? null : { text: async () => value };
      },
    },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response("{}", { status: 404 })
  );
  sql.exec(
    `INSERT INTO users (id, login, created_at, updated_at) VALUES
       (${HOST}, 'host', 1, 1), (${MEMBER}, 'member', 1, 1);
     INSERT INTO studios (id, owner_id, title, visibility, invite_token, created_at, updated_at)
       VALUES ('${STUDIO}', ${HOST}, '授業', 'members', 'token', 1, 1);
     INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1), ('${STUDIO}', ${MEMBER}, 'member', 1);
     INSERT INTO studio_collections (id, studio_id, title, position, draft, created_at, updated_at)
       VALUES ('${COLLECTION}', '${STUDIO}', '第 1 回', 1, 0, 1, 1);`
  );
  for (const [index, [id, visibility, hide]] of (
    [
      [OPEN, "public", 0],
      [HIDDEN, "unlisted", 1],
      [NEXT, "public", 0],
    ] as const
  ).entries()) {
    const gist = String(index + 1).repeat(32);
    const revision = sha(String(index + 1));
    sql.exec(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, current_revision, published_revision, sealed_through, created_at, updated_at)
         VALUES ('${id}', ${HOST}, '${id}', '${visibility}', '${gist}', '${revision}', '${revision}', 1, 1, 1);
       INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES ('${gist}', '${revision}', 1);
       INSERT INTO studio_entries (collection_id, sketch_id, kind, added_revision, hide_code, added_at, added_by)
         VALUES ('${COLLECTION}', '${id}', 'pick', '${revision}', ${hide}, ${10 - index}, ${HOST});`
    );
    bucket.set(revisionKey(gist, revision), JSON.stringify(FILES));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

async function call(
  route: Promise<unknown>,
  method: "GET" | "POST",
  body?: unknown
) {
  const handler = ((await route) as Record<string, APIRoute>)[method]!;
  const url = new URL("/api", String(env.PUBLIC_WEB_ORIGIN));
  const response = (await handler({
    url,
    request: new Request(url, {
      method,
      headers: { Origin: url.origin, "Content-Type": "application/json" },
      body: body === undefined ? null : JSON.stringify(body),
    }),
    params: { id: STUDIO, cid: COLLECTION },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  return { status: response.status, body: (await response.json()) as never };
}

const readLesson = async () =>
  (await call(
    import("../src/pages/api/studios/[id]/collections/[cid]/lesson"),
    "GET"
  )) as { status: number; body: Lesson };

const create = async (derivedFrom: unknown, visibility = "public") =>
  (await call(import("../src/pages/api/sketches/index"), "POST", {
    title: "書き換えた",
    visibility,
    derivedFrom,
  })) as { status: number; body: { error?: string; sketch?: { id: string } } };

const from = (sketchId: string, letter: string) => ({
  sketchId,
  revision: sha(letter),
  sourceVisibility: "public",
});

describe("回の並び", () => {
  it("見える作品を並びの順に返し、コードを伏せたピックは存在も返さない", async () => {
    const { status, body } = await readLesson();
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: "第 1 回", submits: true });
    expect(new Set(body.items.map(({ sketchId }) => sketchId))).toEqual(
      new Set([OPEN, NEXT])
    );
    expect(JSON.stringify(body)).not.toContain(HIDDEN);
  });

  it("自分が元の作品から作って保存した作品を添える", async () => {
    sql.exec(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, current_revision, forked_from_sketch_id, created_at, updated_at)
         VALUES ('${MINE}', ${MEMBER}, 'm', 'public', '${"9".repeat(32)}', '${sha("9")}', '${OPEN}', 1, 1)`
    );
    const saved = Object.fromEntries(
      (await readLesson()).body.items.map((item) => [item.sketchId, item.saved])
    );
    expect(saved).toEqual({ [OPEN]: MINE, [NEXT]: null });
  });

  it("所属していない人には、ページと同じく無いことにする", async () => {
    viewer = null;
    expect((await readLesson()).status).toBe(404);
  });

  it("受付を閉じたスタジオでは、出す口を出さない", async () => {
    sql.exec(`UPDATE studios SET archived_at = 5 WHERE id = '${STUDIO}'`);
    expect((await readLesson()).body.submits).toBe(false);
  });
});

describe("初めて保存するときの系譜", () => {
  const count = () =>
    (
      sql
        .prepare(`SELECT COUNT(*) AS n FROM sketches WHERE owner_id = ?`)
        .get(MEMBER) as { n: number }
    ).n;

  it("見えている版を元にした派生として作る", async () => {
    const { status, body } = await create(from(OPEN, "1"));
    expect(status).toBe(201);
    expect(
      sql
        .prepare(
          `SELECT forked_from_sketch_id AS source, forked_from_revision AS revision,
                  forked_from_digest IS NOT NULL AS digest
             FROM sketches WHERE id = ?`
        )
        .get(body.sketch?.id ?? "")
    ).toEqual({ source: OPEN, revision: sha("1"), digest: 1 });
  });

  it("指定が無ければ、ふつうの新しい作品になる", async () => {
    const { status, body } = await create(undefined);
    expect(status).toBe(201);
    expect(
      sql
        .prepare(
          "SELECT forked_from_sketch_id AS source FROM sketches WHERE id = ?"
        )
        .get(body.sketch?.id ?? "")
    ).toEqual({ source: null });
  });

  it.each([
    ["無い作品", from("NoSuchSketch0001", "1"), 404, "not_found"],
    ["その作品に無い版", from(OPEN, "f"), 404, "not_found"],
    ["形の違う指定", { sketchId: OPEN }, 400, "invalid_input"],
  ])("%s は断り、何も作らない", async (_name, origin, status, error) => {
    expect(await create(origin)).toMatchObject({ status, body: { error } });
    expect(count()).toBe(0);
  });

  it("作者が書いている途中の、まだ見せていない版からは作れない", async () => {
    const gist = "1".repeat(32);
    bucket.set(revisionKey(gist, sha("e")), JSON.stringify(FILES));
    sql.exec(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES ('${gist}', '${sha("e")}', 9);
       UPDATE sketches SET current_revision = '${sha("e")}' WHERE id = '${OPEN}'`
    );
    expect((await create(from(OPEN, "e"))).status).toBe(404);
    expect(count()).toBe(0);
    expect((await create(from(OPEN, "1"))).status).toBe(201);
  });

  it("書いている間に元が限定公開に変わったら、公開では作らせない (#975)", async () => {
    sql.exec(
      `UPDATE sketches SET visibility = 'unlisted' WHERE id = '${OPEN}'`
    );
    expect(await create(from(OPEN, "1"))).toMatchObject({
      status: 409,
      body: { error: "source_unlisted" },
    });
    expect(count()).toBe(0);
    expect((await create(from(OPEN, "1"), "unlisted")).status).toBe(201);
  });
});

describe("エディタの URL と前後", () => {
  const ref = {
    studioId: STUDIO,
    collectionId: COLLECTION,
    sketchId: OPEN,
  };

  it("URL と行き来でき、形の違うものは読まない", () => {
    const search = lessonPath(ref).slice("/edit".length);
    expect(lessonFromUrl(search)).toEqual(ref);
    expect(lessonFromUrl(`?lesson=${STUDIO}.${COLLECTION}`)).toBeNull();
    expect(lessonFromUrl("?lesson=../a.b.c")).toBeNull();
    // 止まらなくなった作品を開き直しても、教材は開いたまま (#586)。
    expect(
      reopenTarget(new URL(reopenPath(search), "https://x.test").search)
    ).toBe(`/edit${search}`);
  });

  it("前後は同じ種類の作品だけを辿る", () => {
    const item = (sketchId: string, kind: "pick" | "entry") =>
      ({ sketchId, kind }) as LessonItem;
    const lesson: Lesson = {
      title: "t",
      submits: true,
      items: [item("a", "pick"), item("b", "entry"), item("c", "pick")],
    };
    expect(lessonPosition(lesson, "a")).toMatchObject({
      position: 0,
      length: 2,
      previous: null,
      next: { sketchId: "c" },
    });
    expect(lessonPosition(lesson, "b")).toMatchObject({
      length: 1,
      next: null,
    });
    expect(lessonPosition(lesson, "z")).toBeNull();
  });
});
