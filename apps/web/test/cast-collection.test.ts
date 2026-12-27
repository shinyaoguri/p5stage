/**
 * コレクションを Cast で順に映す API (#1437 / ADR 1437)。見える範囲と、渡す版を、本物の API と
 * D1 の移行で確かめる。
 */

import { environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CastCollection } from "../src/lib/cast/collection";
import * as phases from "../src/lib/release/stages";
import { GET as list } from "../src/pages/api/cast/collections/[ref]";
import { POST as perform } from "../src/pages/api/cast/works/[id]/perform";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));
/** 版ごとのコピー。渡った版の名前を中身にして返す。 */
const copies = new Set<string>();
vi.mock("../src/lib/sketches/revision-store", () => ({
  getRevision: async (_: unknown, __: string, revision: string) =>
    copies.has(revision) ? { "index.html": revision } : null,
}));

const HOST = 1;
const STUDENT = 2;
const OUTSIDER = 3;
const STUDIO = "studio0000000001";
const OPEN = "collection000001";
const DRAFT = "collection000002";
const PUBLIC = "StudentPublic000";
const UNLISTED = "StudentUnlisted0";
const CONCEALED = "HostHiddenCode00";
const FIRST = "a".repeat(40);
const LATER = "b".repeat(40);

let sql: ReturnType<typeof migratedSqlite>;
beforeEach(() => {
  viewer = HOST;
  copies.clear();
  copies.add(FIRST).add(LATER);
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at) VALUES
       (${HOST},'host',1,1),(${STUDENT},'student',1,1),(${OUTSIDER},'out',1,1);
     INSERT INTO studios (id,title,visibility,join_policy,invite_token,owner_id,created_at,updated_at)
       VALUES ('${STUDIO}','授業','unlisted','invite','t',${HOST},1,1);
     INSERT INTO studio_members (studio_id,user_id,role,joined_at) VALUES
       ('${STUDIO}',${HOST},'host',1),('${STUDIO}',${STUDENT},'member',1);`
  );
  for (const [id, hidden, seconds] of [
    [OPEN, 0, 40],
    [DRAFT, 1, null],
  ] as const) {
    sql
      .prepare(
        `INSERT INTO studio_collections
           (id, studio_id, title, position, draft, play_seconds, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, 1, 1)`
      )
      .run(id, STUDIO, id, hidden, seconds);
  }
  for (const [id, owner, visibility, hideCode, seconds, at] of [
    [PUBLIC, STUDENT, "public", 0, 90, 1],
    [UNLISTED, STUDENT, "unlisted", 0, null, 2],
    [CONCEALED, HOST, "unlisted", 1, null, 3],
  ] as const) {
    sql
      .prepare(
        `INSERT INTO sketches (id, owner_id, title, visibility, gist_id,
           current_revision, published_revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`
      )
      .run(id, owner, id, visibility, `gist-${id}`, LATER, LATER);
    sql
      .prepare(
        `INSERT INTO studio_entries (collection_id, sketch_id, added_by,
           added_at, added_revision, kind, hide_code, play_seconds)
         VALUES (?, ?, ?, ?, ?, CASE ? WHEN 1 THEN 'pick' ELSE 'entry' END, ?, ?)`
      )
      .run(OPEN, id, owner, at, FIRST, hideCode, hideCode, seconds);
  }
  Object.assign(env, environmentOrigins("production"), { DB: asD1(sql) });
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

function call(
  handler: typeof list,
  path: string,
  params: Record<string, string>
): Promise<Response> {
  const url = new URL(path, String(env.PUBLIC_WEB_ORIGIN));
  const request = new Request(url, {
    headers: { Origin: String(env.PUBLIC_CAST_ORIGIN) },
  });
  return Promise.resolve(
    handler({ request, url, params } as unknown as Parameters<typeof list>[0])
  );
}
const open = (ref = `${STUDIO}.${OPEN}`) =>
  call(list, `/api/cast/collections/${ref}`, { ref });
const play = (id: string, ref = `${STUDIO}.${OPEN}`) =>
  call(perform, `/api/cast/works/${id}/perform?collection=${ref}`, { id });
const errorOf = async (response: Response) => [
  response.status,
  ((await response.json()) as { error: string }).error,
];

describe("コレクションの作品の一覧", () => {
  it("ページと同じ並びで、映しておく長さと映せるかを返す", async () => {
    const response = await open();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const { title, works } = (await response.json()) as CastCollection;
    expect(title).toBe(OPEN);
    expect(
      works.map(({ id, author, own, seconds, performable }) => [
        id,
        author,
        own,
        seconds,
        performable,
      ])
    ).toEqual([
      [CONCEALED, "host", true, 40, true],
      [PUBLIC, "student", false, 90, true],
      [UNLISTED, "student", false, 40, false],
    ]);
  });

  it("所属していない人には、限定公開の提出も題名も渡さない", async () => {
    viewer = OUTSIDER;
    const text = await (await open()).text();
    expect(text).toContain(PUBLIC);
    expect(text).not.toContain(UNLISTED);
  });

  it("見えないコレクション・無いコレクション・壊れた指定は、どれも見つからない", async () => {
    expect((await open(`${STUDIO}.${DRAFT}`)).status).toBe(200);
    viewer = STUDENT;
    for (const ref of [
      `${STUDIO}.${DRAFT}`,
      `${STUDIO}.collection000099`,
      STUDIO,
      `${STUDIO}.${OPEN}.x`,
      "../users",
    ])
      expect(await errorOf(await open(ref)), ref).toEqual([404, "not_found"]);
    viewer = OUTSIDER;
    sql.exec("UPDATE studios SET visibility='members'");
    expect(await errorOf(await open())).toEqual([404, "not_found"]);
  });

  it("ログインと、Cast を提供していることが要る", async () => {
    viewer = 0;
    expect((await open()).status).toBe(401);
    viewer = HOST;
    vi.spyOn(phases, "phaseOf").mockReturnValue("dev");
    expect((await open()).status).toBe(403);
  });
});

describe("コレクションから映す", () => {
  it("出された版を渡し、作者がその後に保存しても変えない。出し直すと変わる", async () => {
    expect(await (await play(PUBLIC)).json()).toMatchObject({
      revision: FIRST,
      files: { "index.html": FIRST },
      work: { id: PUBLIC, own: false },
    });
    // 自作も、最新ではなく出された版。
    expect(await (await play(CONCEALED)).json()).toMatchObject({
      revision: FIRST,
    });
    sql.exec(`UPDATE studio_entries SET added_revision='${LATER}'`);
    expect(await (await play(PUBLIC)).json()).toMatchObject({
      revision: LATER,
    });
  });

  it("公開をやめた作品・取り下げた作品・見えないコレクションは断る", async () => {
    const refused = [404, "work_unavailable"];
    expect(await errorOf(await play(UNLISTED))).toEqual(refused);
    expect(await errorOf(await play(PUBLIC, `${STUDIO}.${DRAFT}`))).toEqual(
      refused
    );
    sql.exec(`DELETE FROM studio_entries WHERE sketch_id='${PUBLIC}'`);
    expect(await errorOf(await play(PUBLIC))).toEqual(refused);
    sql.exec(`UPDATE sketches SET visibility='unlisted' WHERE id='${PUBLIC}'`);
    expect(await errorOf(await play(PUBLIC))).toEqual(refused);
  });

  it("出された版の中身が無ければ断る", async () => {
    copies.delete(FIRST);
    expect(await errorOf(await play(PUBLIC))).toEqual([409, "work_not_ready"]);
  });
});
