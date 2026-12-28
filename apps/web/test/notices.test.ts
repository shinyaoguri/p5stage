/**
 * フォローとお知らせ (#1558 / ADR 0444)。本物の API と D1 の移行で、何が誰に知らされるかを確かめる。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Notice } from "../src/lib/notices/notice";
import * as phases from "../src/lib/release/stages";
import { createCollection, updateCollection } from "../src/lib/studios/store";
import { FOLLOW_LIMIT, listFollowing } from "../src/lib/users/follows";
import {
  DELETE as unfollow,
  GET as following,
  PUT as follow,
} from "../src/pages/api/follows/[login]";
import { GET as list } from "../src/pages/api/notices/index";
import { PUT as seen } from "../src/pages/api/notices/seen";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));

const ALICE = 1;
const BOB = 2;
const HOST = 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 28);

let sql: ReturnType<typeof migratedSqlite>;
let DB: D1Database;

function sketch(
  id: string,
  owner: number,
  { visibility = "public", live = null as number | null } = {}
): void {
  sql
    .prepare(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, current_revision,
         published_revision, thumbnail_revision, published_thumbnail_revision, live_since,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'r1', 'r1', 'r1', 'r1', ?, 1, 1)`
    )
    .run(id, owner, id, visibility, `gist-${id}`, live);
}

const setLive = (id: string, since: number | null) =>
  sql.prepare("UPDATE sketches SET live_since = ? WHERE id = ?").run(since, id);

function enter(collection: string, id: string, by: number, at: number): void {
  sql
    .prepare(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at,
         added_revision, kind) VALUES (?, ?, ?, ?, 'r1', 'entry')`
    )
    .run(collection, id, by, at);
}

const input = (over: object = {}) => ({
  title: "第 4 回",
  description: "",
  deadlineAt: null,
  draft: false,
  hostsOnly: false,
  templateSketchId: null,
  opensAt: null,
  closeAtDeadline: false,
  entryLimit: null,
  publicOnly: false,
  shareWork: false,
  playSeconds: null,
  ...over,
});

async function collection(over: object = {}, now = Date.now()) {
  const made = await createCollection(DB, "studio", HOST, input(over), now);
  if (made === null) throw new Error("コレクションを作れなかった");
  return made.id;
}

function call(
  route: APIRoute,
  path: string,
  method = "GET",
  { body = undefined as unknown, params = {}, origin = "" } = {}
): Promise<Response> {
  const web = String(env.PUBLIC_WEB_ORIGIN);
  const url = new URL(path, web);
  const request = new Request(url, {
    method,
    headers: { Origin: origin || web, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return Promise.resolve(
    route({ request, url, params } as unknown as Parameters<APIRoute>[0])
  );
}

const followAs = (route: APIRoute, method: string, login: string) =>
  call(route, `/api/follows/${login}`, method, { params: { login } });

async function read(as: number): Promise<{ at: number; notices: Notice[] }> {
  viewer = as;
  const response = await call(list, "/api/notices");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return (await response.json()) as { at: number; notices: Notice[] };
}

const kinds = async (as: number) =>
  (await read(as)).notices.map(({ kind, unread }) => [kind, unread]);

async function see(as: number): Promise<void> {
  const { at } = await read(as);
  const response = await call(seen, "/api/notices/seen", "PUT", {
    body: { at },
  });
  expect(response.status).toBe(204);
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  viewer = ALICE;
  sql = migratedSqlite();
  sql.exec(`
    INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
      (${ALICE}, 'alice', NULL, 1, 1), (${BOB}, 'bob', 'https://a.test/b', 1, 1),
      (${HOST}, 'host', NULL, 1, 1);
    INSERT INTO studios (id, owner_id, title, invite_token, created_at, updated_at)
      VALUES ('studio', ${HOST}, '演習', 'token', 1, 1);
    INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
      ('studio', ${HOST}, 'host', 1), ('studio', ${ALICE}, 'member', 1);`);
  DB = asD1(sql);
  Object.assign(env, environmentOrigins("production"), {
    DB,
    LIKE_RATE_LIMITER: { limit: async () => ({ success: true }) },
  });
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sql.close();
});

describe("フォロー", () => {
  it("する・やめるは何度押しても同じ", async () => {
    const state = async (route: APIRoute, method: string) =>
      (await followAs(route, method, "BOB")).json();
    expect(await state(following, "GET")).toEqual({ following: false });
    for (let i = 0; i < 2; i++)
      expect(await state(follow, "PUT")).toEqual({ following: true });
    expect(await state(following, "GET")).toEqual({ following: true });
    for (let i = 0; i < 2; i++)
      expect(await state(unfollow, "DELETE")).toEqual({ following: false });
  });

  it("自分・居ない人・未ログイン・よそからの要求は断る", async () => {
    expect((await followAs(follow, "PUT", "alice")).status).toBe(400);
    expect((await followAs(follow, "PUT", "nobody")).status).toBe(404);
    const foreign = await call(follow, "/api/follows/bob", "PUT", {
      params: { login: "bob" },
      origin: "https://evil.test",
    });
    expect(foreign.status).toBe(403);
    viewer = 0;
    expect((await followAs(following, "GET", "bob")).status).toBe(401);
    expect((await call(list, "/api/notices")).status).toBe(401);
    expect(sql.prepare("SELECT * FROM follows").all()).toEqual([]);
  });

  it("上限に達したら足さない。フォロー中の人には成功を返す", async () => {
    await followAs(follow, "PUT", "bob");
    sql.exec(`
      INSERT INTO users (id, login, created_at, updated_at)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${FOLLOW_LIMIT - 1})
        SELECT 100 + i, 'u' || i, 1, 1 FROM n;
      INSERT INTO follows (follower_id, followee_id, created_at)
        SELECT ${ALICE}, id, 1 FROM users WHERE id > 100;`);
    expect((await followAs(follow, "PUT", "host")).status).toBe(409);
    expect((await followAs(follow, "PUT", "bob")).status).toBe(200);
  });

  it("続けて押しすぎたら 429", async () => {
    env.LIKE_RATE_LIMITER = { limit: async () => ({ success: false }) };
    expect((await followAs(follow, "PUT", "bob")).status).toBe(429);
    expect((await followAs(following, "GET", "bob")).status).toBe(200);
  });
});

describe("ライブの知らせ", () => {
  beforeEach(async () => {
    sketch("rain", BOB);
    await followAs(follow, "PUT", "bob");
  });

  it("フォロー中の人のライブだけを、作品へのリンクと絵を付けて出す", async () => {
    setLive("rain", START - MINUTE);
    sketch("mine", ALICE, { live: START });
    sketch("other", HOST, { live: START });
    expect((await read(ALICE)).notices).toEqual([
      {
        kind: "live",
        at: START - MINUTE,
        unread: true,
        href: "/@bob/rain",
        title: "rain",
        from: "bob",
        avatarUrl: "https://a.test/b",
        imageUrl: expect.stringContaining("/t/rain/r1") as string,
        deadlineAt: null,
        fresh: 0,
      },
    ]);
    setLive("rain", null);
    expect(await kinds(ALICE)).toEqual([]);
  });

  it("限定公開・運営が止めた作品は出さない", async () => {
    setLive("rain", START);
    sql.exec("UPDATE sketches SET visibility = 'unlisted' WHERE id = 'rain'");
    expect(await kinds(ALICE)).toEqual([]);
    sql.exec(
      "UPDATE sketches SET visibility = 'public', moderation_hold = 'hidden' WHERE id = 'rain'"
    );
    expect(await kinds(ALICE)).toEqual([]);
  });

  it("同じ人が 2 つ同時に見せていても 1 件にまとめる", async () => {
    setLive("rain", START - HOUR);
    sketch("snow", BOB, { live: START });
    expect((await read(ALICE)).notices.map(({ title }) => title)).toEqual([
      "snow",
    ]);
  });

  it("見た後すぐの始め直しは未読にせず、10 分を過ぎた始め直しは未読にする", async () => {
    setLive("rain", START - MINUTE);
    await see(ALICE);
    expect(await kinds(ALICE)).toEqual([["live", false]]);
    vi.setSystemTime(START + HOUR);
    setLive("rain", START + 9 * MINUTE);
    expect(await kinds(ALICE)).toEqual([["live", false]]);
    setLive("rain", START + 11 * MINUTE);
    expect(await kinds(ALICE)).toEqual([["live", true]]);
  });

  it("ほかの人の知らせを見ても、この人の次のライブは未読", async () => {
    await see(ALICE);
    setLive("rain", START + MINUTE);
    expect(await kinds(ALICE)).toEqual([["live", true]]);
  });
});

describe("メンバーへの知らせ", () => {
  it("新しいコレクションは、準備中を外したときに 1 度だけ", async () => {
    const id = await collection({ draft: true });
    expect(await kinds(ALICE)).toEqual([]);
    const edit = (draft: boolean) =>
      updateCollection(DB, "studio", id, HOST, input({ draft }), Date.now());

    vi.setSystemTime(START + HOUR);
    await edit(false);
    const { notices } = await read(ALICE);
    expect(notices).toMatchObject([
      {
        kind: "collection",
        at: START + HOUR,
        unread: true,
        href: `/studios/studio/collections/${id}`,
        title: "第 4 回",
        from: "演習",
      },
    ]);
    await see(ALICE);

    // 直しても、隠して見せ直しても、新しい知らせにはしない。
    vi.setSystemTime(START + 2 * HOUR);
    await edit(false);
    await edit(true);
    await edit(false);
    expect(await kinds(ALICE)).toEqual([["collection", false]]);
  });

  it("前から見えていたコレクションを直しても知らせない", async () => {
    const id = await collection();
    sql.exec("UPDATE studio_collections SET shown_at = NULL");
    await updateCollection(DB, "studio", id, HOST, input(), Date.now());
    expect(await kinds(ALICE)).toEqual([]);
  });

  it("参加する前・30 日より前のことは知らせない", async () => {
    await collection();
    sql
      .prepare("UPDATE studio_members SET joined_at = ? WHERE user_id = ?")
      .run(START + 1, ALICE);
    expect(await kinds(ALICE)).toEqual([]);
    sql.exec("UPDATE studio_members SET joined_at = 1");
    expect(await kinds(ALICE)).toEqual([["collection", true]]);
    vi.setSystemTime(START + 31 * DAY);
    expect(await kinds(ALICE)).toEqual([]);
  });

  it("締切の 24 時間前から、まだ出していない人にだけ知らせる", async () => {
    const deadlineAt = START + 3 * DAY;
    const id = await collection({ deadlineAt });
    await see(ALICE);
    expect(await kinds(ALICE)).toEqual([["collection", false]]);

    vi.setSystemTime(deadlineAt - DAY + MINUTE);
    expect((await read(ALICE)).notices).toMatchObject([
      { kind: "deadline", unread: true, deadlineAt },
    ]);
    await see(ALICE);
    expect(await kinds(ALICE)).toEqual([["deadline", false]]);

    sketch("work", ALICE);
    enter(id, "work", ALICE, Date.now());
    expect(await kinds(ALICE)).toEqual([["collection", false]]);

    sql.exec("DELETE FROM studio_entries");
    vi.setSystemTime(deadlineAt + 1);
    expect(await kinds(ALICE)).toEqual([["collection", false]]);
  });

  it("閉じた・消した・運営が止めた・抜けたスタジオのことは知らせない", async () => {
    await collection();
    for (const [change, back] of [
      ["archived_at = 1", "archived_at = NULL"],
      ["deleted_at = 1", "deleted_at = NULL"],
      ["moderation_hold = 'hidden'", "moderation_hold = NULL"],
    ]) {
      sql.exec(`UPDATE studios SET ${change}`);
      expect(await kinds(ALICE)).toEqual([]);
      sql.exec(`UPDATE studios SET ${back}`);
    }
    expect(await kinds(ALICE)).toHaveLength(1);
    expect(await kinds(BOB)).toEqual([]);
    sql.exec(`DELETE FROM studio_members WHERE user_id = ${ALICE}`);
    expect(await kinds(ALICE)).toEqual([]);
  });
});

describe("主催への知らせ", () => {
  it("コレクションごとに 1 件へまとめ、まだ見ていない数と最後の作品の絵を付ける", async () => {
    const id = await collection();
    sketch("a", ALICE, { visibility: "unlisted" });
    sketch("b", BOB);
    sketch("own", HOST);
    enter(id, "a", ALICE, START - HOUR);
    enter(id, "own", HOST, START);
    const [first] = (await read(HOST)).notices;
    expect(first).toMatchObject({ kind: "entries", unread: true, fresh: 1 });
    await see(HOST);
    expect(await kinds(HOST)).toEqual([["entries", false]]);

    vi.setSystemTime(START + HOUR);
    enter(id, "b", BOB, START + HOUR);
    const { notices } = await read(HOST);
    expect(notices).toMatchObject([
      { kind: "entries", at: START + HOUR, unread: true, fresh: 1 },
    ]);
    expect(notices[0]?.imageUrl).toContain("/t/b/");
    // 出した人の側には、出されたことを知らせない。
    expect(await kinds(ALICE)).toEqual([["collection", true]]);
  });
});

it("ライブ、締切の近い順、残りは新しい順に並べる", async () => {
  await collection({ title: "古い回" }, START - 2 * DAY);
  await collection({ title: "新しい回" }, START - DAY);
  await collection({ title: "あと 5 時間", deadlineAt: START + 5 * HOUR });
  await collection({ title: "あと 2 時間", deadlineAt: START + 2 * HOUR });
  sketch("rain", BOB, { live: START - 10 * DAY });
  await followAs(follow, "PUT", "bob");
  expect((await read(ALICE)).notices.map(({ title }) => title)).toEqual([
    "rain",
    "あと 2 時間",
    "あと 5 時間",
    "新しい回",
    "古い回",
  ]);
});

it("先の時刻を送っても、これからの知らせは未読のまま残る", async () => {
  viewer = ALICE;
  const send = (at: unknown) =>
    call(seen, "/api/notices/seen", "PUT", { body: { at } });
  expect((await send(START + DAY)).status).toBe(204);
  expect((await send("now")).status).toBe(400);
  vi.setSystemTime(START + MINUTE);
  await collection();
  expect(await kinds(ALICE)).toEqual([["collection", true]]);
});

it("段階が Dev の間、本番では使えない", async () => {
  vi.mocked(phases.phaseOf).mockImplementation((feature) =>
    feature === "followNotices" ? "dev" : "production"
  );
  for (const response of [
    await call(list, "/api/notices"),
    await call(seen, "/api/notices/seen", "PUT", { body: { at: 1 } }),
    await followAs(follow, "PUT", "bob"),
  ])
    expect(response.status).toBe(403);
});

it("ライブとスタジオを閉じた環境では、その知らせを出さない", async () => {
  await collection();
  sketch("rain", BOB, { live: START });
  await followAs(follow, "PUT", "bob");
  vi.mocked(phases.phaseOf).mockImplementation((feature) =>
    feature === "liveViewing" ? "dev" : "production"
  );
  expect(await kinds(ALICE)).toEqual([["collection", true]]);
  vi.mocked(phases.phaseOf).mockImplementation((feature) =>
    feature === "studioParticipation" ? "dev" : "production"
  );
  expect(await kinds(ALICE)).toEqual([["live", true]]);
});

it("フォロー中の人は、新しくフォローした順に本人の分だけ並ぶ", async () => {
  await followAs(follow, "PUT", "bob");
  vi.setSystemTime(START + MINUTE);
  await followAs(follow, "PUT", "host");
  expect((await listFollowing(DB, ALICE)).map(({ login }) => login)).toEqual([
    "host",
    "bob",
  ]);
  expect(await listFollowing(DB, BOB)).toEqual([]);
});
