/**
 * コレクションを Cast で順に映す API (#1437 / ADR 1437)。見える範囲と、渡す版を、本物の API と
 * D1 の移行で確かめる。
 */

import { defaultCastMapping, environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CastCollection } from "../src/lib/cast/collection";
import { castMessages } from "../src/lib/i18n/cast";
import * as phases from "../src/lib/release/stages";
import {
  GET as list,
  POST as mark,
  PUT as choose,
} from "../src/pages/api/cast/collections/[ref]";
import { GET as check } from "../src/pages/api/cast/works/[id]/index";
import { POST as perform } from "../src/pages/api/cast/works/[id]/perform";
import {
  latestRehearsal,
  rehearsalDetail,
} from "../src/scripts/cast/rehearsal";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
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
const WALL = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";
/** マッピングの ID。 */
const TOWER = "tower";
const OTHER_WALL = "other-wall";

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
  // Cast を提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する。
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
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
const verify = (id: string, ref = `${STUDIO}.${OPEN}`) =>
  call(check, `/api/cast/works/${id}?collection=${ref}`, { id });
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

  it("ログインしていない人には、公開の作品だけを渡す (#1114)", async () => {
    viewer = 0;
    const text = await (await open()).text();
    expect(text).toContain(PUBLIC);
    expect(text).not.toContain(UNLISTED);
    expect((await play(PUBLIC)).status).toBe(200);
    expect((await play(UNLISTED)).status).toBe(404);
    expect((await open(`${STUDIO}.${DRAFT}`)).status).toBe(404);
    sql.exec("UPDATE studios SET visibility='members'");
    expect((await open()).status).toBe(404);
    expect((await play(PUBLIC)).status).toBe(404);
  });

  it("Cast を提供していることが要る", async () => {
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

describe("今回映す作品 (#1112)", () => {
  const choose = (...ids: string[]) =>
    sql.exec(
      `UPDATE studio_collections SET program_chosen=1 WHERE id='${OPEN}';
       UPDATE studio_entries SET in_program =
         sketch_id IN (${ids.map((id) => `'${id}'`).join(",") || "NULL"}) IS TRUE`
    );
  const listed = async () => {
    const { works, chosenFrom } = (await (
      await open()
    ).json()) as CastCollection;
    return [chosenFrom, works.map(({ id }) => id)];
  };

  it("主催には選んだ作品だけを並べ、外した作品は映す直前にも断る", async () => {
    expect(await listed()).toEqual([null, [CONCEALED, PUBLIC, UNLISTED]]);
    choose(PUBLIC);
    expect(await listed()).toEqual([3, [PUBLIC]]);
    expect((await play(PUBLIC)).status).toBe(200);
    // 映している間の確認 (#1443) も同じ答えになる。
    expect((await verify(PUBLIC)).status).toBe(200);
    expect(await errorOf(await verify(CONCEALED))).toEqual([
      404,
      "work_unavailable",
    ]);
    expect(await errorOf(await play(CONCEALED))).toEqual([
      404,
      "work_unavailable",
    ]);
    choose();
    expect(await listed()).toEqual([3, []]);
  });

  it("選んでも、他人の限定公開の作品は映せない。公開すれば映せる", async () => {
    choose(UNLISTED);
    expect((await play(UNLISTED)).status).toBe(404);
    sql.exec(`UPDATE sketches SET visibility='public'`);
    expect(await (await play(UNLISTED)).json()).toMatchObject({
      revision: FIRST,
    });
  });

  it("主催でない人には、選んだことも選んだ作品も分からない", async () => {
    viewer = STUDENT;
    const before = await (await open()).text();
    choose(PUBLIC);
    expect(await (await open()).text()).toBe(before);
    expect((await play(UNLISTED)).status).toBe(200);
  });

  it("発表するまで、受賞の順には並べない", async () => {
    sql.exec(
      `UPDATE studio_entries SET award='最優秀賞', award_rank=1 WHERE sketch_id='${UNLISTED}'`
    );
    expect(await listed()).toEqual([null, [CONCEALED, PUBLIC, UNLISTED]]);
    sql.exec("UPDATE studio_collections SET results_published_at=1");
    expect(await listed()).toEqual([null, [UNLISTED, CONCEALED, PUBLIC]]);
  });
});

describe("作品ごとの映し方 (#1439)", () => {
  beforeEach(() => {
    for (const [stage, mapping] of [
      [WALL, TOWER],
      [ELSEWHERE, OTHER_WALL],
    ] as const) {
      sql.exec(
        `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
           VALUES ('${stage}', ${HOST}, '壁', 'unlisted', '{}', 0, 0);
         INSERT INTO cast_mappings (id, owner_id, stage_id, stage_version,
           stage_shape_version, name, mapping, created_at, updated_at)
           VALUES ('${mapping}', ${HOST}, '${stage}', 1, 1, '塔', '{}', 0, 0)`
      );
    }
    sql.exec(`UPDATE studio_collections SET stage_id='${WALL}'`);
  });

  const put = async (works: unknown, origin?: string) => {
    const ref = `${STUDIO}.${OPEN}`;
    const url = new URL(
      `/api/cast/collections/${ref}`,
      String(env.PUBLIC_WEB_ORIGIN)
    );
    const request = new Request(url, {
      method: "PUT",
      headers: {
        Origin: origin ?? String(env.PUBLIC_CAST_ORIGIN),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ works }),
    });
    return choose({ request, url, params: { ref } } as unknown as Parameters<
      typeof choose
    >[0]) as Promise<Response>;
  };
  const rows = async (response: Response) =>
    Object.fromEntries(
      ((await response.json()) as CastCollection).works.map(
        ({ id, mapping, mappingLost, fit }) => [
          id,
          [mapping?.name ?? null, mappingLost, fit],
        ]
      )
    );
  const NONE = [null, false, null];

  it("主催が選ぶと、挙げた作品だけが変わる。外すと戻る", async () => {
    const chosen = await put({
      [PUBLIC]: { mapping: TOWER, fit: "cover" },
      [UNLISTED]: { mapping: null, fit: "stretch" },
    });
    expect(await rows(chosen)).toEqual({
      [PUBLIC]: ["塔", false, "cover"],
      [UNLISTED]: [null, false, "stretch"],
      [CONCEALED]: NONE,
    });
    expect(
      await rows(await put({ [PUBLIC]: { mapping: null, fit: null } }))
    ).toMatchObject({
      [PUBLIC]: NONE,
      [UNLISTED]: [null, false, "stretch"],
    });
  });

  it("別のステージのマッピングが 1 つでもあれば、どれも変えない", async () => {
    const mixed = await put({
      [PUBLIC]: { mapping: TOWER, fit: null },
      [CONCEALED]: { mapping: OTHER_WALL, fit: null },
    });
    expect(await errorOf(mixed)).toEqual([400, "invalid_input"]);
    expect((await rows(await open()))[PUBLIC]).toEqual(NONE);
  });

  it("壊れた本文・ここに無い作品・別のサイトからの要求は断る", async () => {
    for (const works of [
      null,
      [],
      {},
      { [PUBLIC]: { mapping: TOWER } },
      { [PUBLIC]: { mapping: TOWER, fit: "zoom" } },
      { [PUBLIC]: { mapping: 1, fit: null } },
      { NoSuchSketch0000: { mapping: TOWER, fit: null } },
    ])
      expect((await put(works)).status, JSON.stringify(works)).toBe(400);
    const works = { [PUBLIC]: { mapping: TOWER, fit: null } };
    expect((await put(works, "https://example.com")).status).toBe(403);
  });

  it("主催でない人は変えられない", async () => {
    for (const other of [STUDENT, OUTSIDER]) {
      viewer = other;
      const refused = await put({ [PUBLIC]: { mapping: TOWER, fit: null } });
      expect(await errorOf(refused)).toEqual([404, "not_found"]);
    }
  });

  it("使えなくなったマッピングは印を付ける。限定公開のステージは外の人に出さない", async () => {
    await put({ [PUBLIC]: { mapping: TOWER, fit: null } });
    viewer = OUTSIDER;
    const outside = await (await open()).text();
    expect(outside).not.toContain(TOWER);
    expect(outside).not.toContain(WALL);
    viewer = STUDENT;
    expect((await rows(await open()))[PUBLIC]).toEqual(["塔", false, null]);
    sql.exec(`UPDATE studio_collections SET stage_id='${ELSEWHERE}'`);
    expect((await rows(await open()))[PUBLIC]).toEqual([null, true, null]);
    sql.exec(`UPDATE studio_collections SET stage_id=NULL`);
    expect((await rows(await open()))[PUBLIC]).toEqual(NONE);
  });
});

describe("映して確かめた記録 (#1113)", () => {
  const canvas = { width: 1920, height: 1080 };
  const mapping = defaultCastMapping(canvas, [canvas]);
  const [output] = mapping.outputs;
  beforeEach(() => {
    sql.exec(
      `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
         VALUES ('${WALL}', ${HOST}, '壁', 'unlisted', '{}', 0, 0);
       UPDATE studio_collections SET stage_id='${WALL}'`
    );
    for (const id of [TOWER, OTHER_WALL])
      sql
        .prepare(
          `INSERT INTO cast_mappings (id, owner_id, stage_id, stage_version,
             stage_shape_version, name, mapping, created_at, updated_at)
             VALUES (?, ${HOST}, '${WALL}', 1, 1, '塔', ?, 0, 0)`
        )
        .run(id, JSON.stringify(mapping));
  });

  const shown = {
    work: PUBLIC,
    place: "output",
    revision: FIRST,
    stageVersion: 1,
    mapping: { id: TOWER, revision: 1 },
    fit: null,
  };
  const post = async (body: unknown): Promise<Response> => {
    const ref = `${STUDIO}.${OPEN}`;
    const url = new URL(
      `/api/cast/collections/${ref}`,
      String(env.PUBLIC_WEB_ORIGIN)
    );
    const request = new Request(url, {
      method: "POST",
      headers: {
        Origin: String(env.PUBLIC_CAST_ORIGIN),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return mark({ request, url, params: { ref } } as unknown as Parameters<
      typeof mark
    >[0]) as Promise<Response>;
  };
  const read = async (response: Response) => {
    const { works } = (await response.json()) as CastCollection;
    return works.find(({ id }) => id === PUBLIC)!;
  };
  /** 決めたマッピングで映す行にして、いまの記録の変わった所を読む。 */
  const changes = async () => {
    const [one] = (await read(await open())).rehearsals;
    return [one?.changed, one?.adjusted];
  };
  const saveMapping = (next: unknown) =>
    sql
      .prepare(
        "UPDATE cast_mappings SET mapping=?, revision=revision+1 WHERE id=?"
      )
      .run(JSON.stringify(next), TOWER);

  it("主催が残すと、作品ごとの記録になる。主催でない人には渡さない", async () => {
    expect((await read(await open())).rehearsals).toEqual([]);
    const { rehearsals } = await read(await post(shown));
    expect(rehearsals).toMatchObject([
      { place: "output", mapping: TOWER, changed: [], adjusted: false },
    ]);
    expect(rehearsals[0]!.at).toBeGreaterThan(0);
    viewer = STUDENT;
    expect((await read(await open())).rehearsals).toEqual([]);
    expect(await errorOf(await post(shown))).toEqual([404, "not_found"]);
  });

  it("作者の保存では変わらず、出し直しで変わる。出し直した版を確かめると戻る", async () => {
    await post(shown);
    sql.exec(`UPDATE sketches SET current_revision='${"c".repeat(40)}'`);
    expect(await changes()).toEqual([[], false]);
    sql.exec(`UPDATE studio_entries SET added_revision='${LATER}'`);
    expect(await changes()).toEqual([["work"], false]);
    await post({ ...shown, revision: LATER });
    expect(await changes()).toEqual([[], false]);
  });

  it("投影面の形・面への割り当て・会場の微調整を分ける", async () => {
    await post(shown);
    // 投影機器だけが動いた。
    sql.exec("UPDATE stages SET version=2");
    expect(await changes()).toEqual([[], true]);
    sql.exec("UPDATE stages SET shape_version=2");
    expect(await changes()).toEqual([["surface"], false]);

    sql.exec("UPDATE stages SET version=1, shape_version=1");
    const mask = [
      { x: 0, y: 0 },
      { x: 9, y: 0 },
      { x: 0, y: 9 },
    ];
    saveMapping({ ...mapping, outputs: [{ ...output, masks: [mask] }] });
    expect(await changes()).toEqual([[], true]);
    const [face] = output!.faces;
    const source = { ...face!.source, width: 100 };
    saveMapping({
      ...mapping,
      outputs: [{ ...output, faces: [{ ...face, source }] }],
    });
    expect(await changes()).toEqual([["assignment"], false]);
  });

  it("選び直したマッピング・消えたマッピング・合わせ方・別のステージ", async () => {
    await post(shown);
    sql.exec(
      `UPDATE studio_entries SET mapping_id='${OTHER_WALL}', fit='cover'`
    );
    expect(await changes()).toEqual([["mapping", "fit"], false]);
    sql.exec("UPDATE studio_entries SET mapping_id=NULL, fit=NULL");
    expect(await changes()).toEqual([[], false]);
    sql.exec(`DELETE FROM cast_mappings WHERE id='${TOWER}'`);
    expect(await changes()).toEqual([["mapping"], false]);
    sql.exec(
      `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
         VALUES ('${ELSEWHERE}', ${HOST}, '別', 'unlisted', '{}', 0, 0);
       UPDATE studio_collections SET stage_id='${ELSEWHERE}'`
    );
    expect(await changes()).toEqual([["stage", "mapping"], false]);
  });

  it("画面が映したものと今が違えば、確かめたことにしない", async () => {
    const refused = [409, "rehearsal_changed"];
    for (const other of [
      { revision: LATER },
      { stageVersion: 2 },
      { fit: "cover" },
      { mapping: { id: TOWER, revision: 2 } },
      { mapping: { id: "none", revision: 1 } },
      { work: "NoSuchSketch0000" },
    ])
      expect(await errorOf(await post({ ...shown, ...other }))).toEqual(
        refused
      );
    sql.exec(`UPDATE studio_entries SET mapping_id='${OTHER_WALL}'`);
    expect(await errorOf(await post(shown))).toEqual(refused);
    expect(await errorOf(await post({ ...shown, mapping: null }))).toEqual(
      refused
    );
    for (const broken of [null, {}, { ...shown, place: "home" }])
      expect(await errorOf(await post(broken))).toEqual([400, "invalid_input"]);
    expect((await read(await open())).rehearsals).toEqual([]);
  });

  it("確かめても、公開をやめた作品は映せない", async () => {
    await post(shown);
    sql.exec(`UPDATE sketches SET visibility='unlisted' WHERE id='${PUBLIC}'`);
    expect((await read(await open())).performable).toBe(false);
    expect((await play(PUBLIC)).status).toBe(404);
  });

  it("模擬投影と出力の記録を分けて持ち、変わっていないほうを出す", async () => {
    await post({ ...shown, mapping: null });
    sql.exec(`UPDATE studio_entries SET added_revision='${LATER}'`);
    const work = await read(
      await post({ ...shown, revision: LATER, place: "simulated" })
    );
    expect(work.rehearsals.map(({ place }) => place)).toEqual([
      "output",
      "simulated",
    ]);
    expect(latestRehearsal(work, TOWER)).toMatchObject({
      place: "simulated",
      changed: [],
    });
    // 決めていない作品は、別のマッピングを開いていれば、確かめたときと違う形で映る。
    const other = latestRehearsal(work, OTHER_WALL);
    expect(other).toMatchObject({
      place: "output",
      changed: ["work", "mapping"],
    });
    expect(rehearsalDetail(other, castMessages("ja"), "ja")).toContain(
      "その後の変更: 出し直し・使うマッピング"
    );
    expect(latestRehearsal({ ...work, rehearsals: [] }, null)).toBeNull();
  });
});
