/**
 * コレクションの中の作品の並べ替え (#1417)。
 *
 * 並べ替えないうちは今までの並びのままで、並べ替えた後に出された作品は末尾に付くこと、出した
 * 時刻と版が動かないこと、主催だけが書けることを、Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  loadStudioPage,
  arrangeEntries,
  setCollectionShow,
  setEntryAward,
  upsertEntry,
} from "../src/lib/studios/store";
import {
  StudioInputError,
  parseEntryArrangement,
  parseShowChange,
} from "../src/lib/studios/input";
import { readShow, showPhase } from "../src/lib/studios/show";

interface FakeStatement {
  readonly sql: string;
  readonly args: SQLInputValue[];
  bind(...next: SQLInputValue[]): FakeStatement;
  run(): Promise<{ results: never[]; meta: { changes: number } }>;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  first(): Promise<Record<string, unknown> | null>;
}

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const allNow = (sql: string, args: SQLInputValue[]) => ({
    results: sqlite
      .prepare(sql)
      .all(...args)
      .map((row) => ({ ...row })),
  });
  const runNow = (sql: string, args: SQLInputValue[]) => {
    // RETURNING 付きの書き込みは行を返す (D1 の first() と同じ)。
    const info = sqlite.prepare(sql).run(...args);
    return { results: [] as never[], meta: { changes: Number(info.changes) } };
  };
  const isRead = (sql: string) => /^\s*SELECT/i.test(sql);
  const statement = (sql: string, args: SQLInputValue[]): FakeStatement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    run: () => Promise.resolve(runNow(sql, args)),
    all: () => Promise.resolve(allNow(sql, args)),
    first: () => {
      const row = sqlite.prepare(sql).get(...args);
      return Promise.resolve(row === undefined ? null : { ...row });
    },
  });

  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: FakeStatement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((item) =>
          isRead(item.sql)
            ? allNow(item.sql, item.args)
            : runNow(item.sql, item.args)
        );
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        return Promise.reject(error);
      }
    },
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const STUDIO = "studio-order-001";
const OTHER_STUDIO = "studio-order-002";
const COLLECTION = "collection-ord01";
const HOST = 1;
const MEMBER_A = 2;
const MEMBER_B = 3;
const OUTSIDER = 4;
const PICK = "SketchPick000001";
const A_FIRST = "SketchAFirst0001";
const B_FIRST = "SketchBFirst0001";
const A_SECOND = "SketchASecond001";
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0),
       (${MEMBER_A}, 'member-a', NULL, 0, 0),
       (${MEMBER_B}, 'member-b', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  // URL を知る人にも見せるスタジオ (非所属者にも公開の作品の行は見える)。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 'unlisted', 0, 0),
            ('${OTHER_STUDIO}', ${MEMBER_A}, 'other', '', 'token2', 'members', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER_A}, 'member', 2),
       ('${STUDIO}', ${MEMBER_B}, 'member', 3),
       ('${OTHER_STUDIO}', ${MEMBER_A}, 'host', 4)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, hosts_only,
        created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', 'コンテスト', '', 0, NULL, 0, 1, 0, 0)`
  );
  for (const [id, owner, kind, addedBy, addedAt] of [
    [PICK, HOST, "pick", HOST, 40],
    [A_FIRST, MEMBER_A, "entry", MEMBER_A, 10],
    [B_FIRST, MEMBER_B, "entry", MEMBER_B, 20],
    [A_SECOND, MEMBER_A, "entry", MEMBER_A, 30],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', 'public', 'rev', 0, 0)`
    );
    sqlite.exec(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('${COLLECTION}', '${id}', ${addedBy}, ${addedAt}, 'rev', '${kind}')`
    );
  }
});

async function seen(viewerId: number | null = MEMBER_A): Promise<string[]> {
  const page = await loadStudioPage(db, STUDIO, viewerId);
  return (page?.collections[0]?.entries ?? []).map((item) => item.sketch.id);
}

/** 並び以外の、出したときの記録。 */
function records(): unknown[] {
  return sqlite
    .prepare(
      `SELECT sketch_id, added_by, added_at, added_revision, kind
         FROM studio_entries ORDER BY sketch_id`
    )
    .all();
}

const reorder = (
  ids: readonly string[],
  by = HOST,
  studioId = STUDIO
): Promise<boolean> =>
  arrangeEntries(db, studioId, COLLECTION, by, { order: ids, seconds: {} });

/** 長さだけを変える。 */
const setSeconds = (
  seconds: Record<string, number | null>,
  by = HOST
): Promise<boolean> =>
  arrangeEntries(db, STUDIO, COLLECTION, by, { order: null, seconds });

async function lengths(): Promise<(number | null | boolean)[][]> {
  const page = await loadStudioPage(db, STUDIO, MEMBER_A);
  return (page?.collections[0]?.entries ?? []).map((item) => [
    item.playSeconds,
    item.placed,
  ]);
}

const DEFAULT = [PICK, A_FIRST, B_FIRST, A_SECOND];

describe("作品の並べ替え (arrangeEntries)", () => {
  // 主催だけのコレクションでは、メンバーに他人の作品が見えない。
  beforeEach(() => {
    sqlite.exec("UPDATE studio_collections SET hosts_only = 0");
  });

  it("主催の決めた順が誰にも同じに見え、出した記録は変わらない", async () => {
    expect(await seen()).toEqual(DEFAULT);
    const before = records();
    const order = [A_SECOND, PICK, B_FIRST, A_FIRST];
    expect(await reorder(order)).toBe(true);
    expect(await seen(HOST)).toEqual(order);
    expect(await seen(MEMBER_A)).toEqual(order);
    expect(await seen(null)).toEqual(order);
    expect(records()).toEqual(before);
  });

  it("含まれない作品は後ろに今までの並びで付き、空の並びで元に戻る", async () => {
    await reorder([B_FIRST]);
    expect(await seen()).toEqual([B_FIRST, PICK, A_FIRST, A_SECOND]);
    expect(await reorder([])).toBe(true);
    expect(await seen()).toEqual(DEFAULT);
  });

  it("出し直しても位置は変わらない", async () => {
    const order = [A_SECOND, B_FIRST, A_FIRST, PICK];
    await reorder(order);
    expect(
      await upsertEntry(
        db,
        {
          collectionId: COLLECTION,
          sketchId: A_SECOND,
          addedBy: MEMBER_A,
          revision: "rev2",
          kind: "entry",
          hideCode: false,
          gistCloneNotice: true,
        },
        NOW
      )
    ).toBe(true);
    expect(await seen()).toEqual(order);
  });

  it("並べ替えた作品は印で動かず、後から出た作品の中では印が先に来る", async () => {
    await reorder([PICK, A_FIRST]);
    for (const [id, rank] of [
      [A_FIRST, 1],
      [A_SECOND, 2],
    ] as const) {
      await setEntryAward(db, STUDIO, COLLECTION, id, HOST, {
        label: "賞",
        rank,
      });
    }
    expect(await seen(HOST)).toEqual([PICK, A_FIRST, A_SECOND, B_FIRST]);
    // 発表の前は、印の付いた順がメンバーに漏れない。
    expect(await seen(MEMBER_B)).toEqual([PICK, A_FIRST, B_FIRST, A_SECOND]);
  });

  it("メンバー・非所属者・ほかのスタジオの主催は並べ替えられない", async () => {
    expect(await reorder([B_FIRST], MEMBER_A)).toBe(false);
    expect(await reorder([B_FIRST], OUTSIDER)).toBe(false);
    expect(await reorder([B_FIRST], MEMBER_A, OTHER_STUDIO)).toBe(false);
    expect(await seen()).toEqual(DEFAULT);
  });

  it("長さだけを変えても並びに触らず、挙げた作品だけが変わる (#1435)", async () => {
    expect(await setSeconds({ [A_FIRST]: 40, [B_FIRST]: 90 })).toBe(true);
    expect(await seen()).toEqual(DEFAULT);
    expect(await lengths()).toEqual([
      [null, false],
      [40, false],
      [90, false],
      [null, false],
    ]);
    await setSeconds({ [A_FIRST]: null });
    // 並べ替えても、出し直しても、長さは残る。
    await reorder([B_FIRST]);
    await upsertEntry(
      db,
      {
        collectionId: COLLECTION,
        sketchId: B_FIRST,
        addedBy: MEMBER_B,
        revision: "rev2",
        kind: "entry",
        hideCode: false,
        gistCloneNotice: true,
      },
      NOW
    );
    expect(await lengths()).toEqual([
      [90, true],
      [null, false],
      [null, false],
      [null, false],
    ]);
    expect(await setSeconds({ [A_FIRST]: 10 }, MEMBER_A)).toBe(false);
  });
});

describe("今回映す作品 (#1112)", () => {
  beforeEach(() => {
    sqlite.exec("UPDATE studio_collections SET hosts_only = 0");
  });
  const choose = (program: readonly string[] | null, by = HOST) =>
    arrangeEntries(db, STUDIO, COLLECTION, by, {
      order: null,
      seconds: {},
      program,
    });
  /** 選んであるか (`programChosen`) と、映す作品。 */
  const program = async (viewer = HOST) => {
    const found = (await loadStudioPage(db, STUDIO, viewer))?.collections[0];
    return [
      found?.programChosen,
      found?.entries
        .filter(({ inProgram }) => inProgram)
        .map(({ sketch }) => sketch.id),
    ];
  };

  it("全部・選んだものだけ・1 つも無い、を区別し、応募は残す", async () => {
    const before = records();
    expect(await program()).toEqual([false, DEFAULT]);
    expect(await choose([B_FIRST, PICK])).toBe(true);
    expect(await program()).toEqual([true, [PICK, B_FIRST]]);
    await choose([]);
    expect(await program()).toEqual([true, []]);
    await choose(null);
    expect(await program()).toEqual([false, DEFAULT]);
    expect(records()).toEqual(before);
  });

  it("並びや長さだけを変えても、選んだものは変わらない", async () => {
    await choose([B_FIRST]);
    await reorder([B_FIRST]);
    await setSeconds({ [A_FIRST]: 40 });
    expect(await program()).toEqual([true, [B_FIRST]]);
  });

  it("取り下げて出し直した作品は加わらず、出し直しだけなら残る", async () => {
    await choose([A_FIRST, B_FIRST]);
    sqlite.exec(`DELETE FROM studio_entries WHERE sketch_id='${B_FIRST}'`);
    for (const sketchId of [A_FIRST, B_FIRST])
      await upsertEntry(
        db,
        {
          collectionId: COLLECTION,
          sketchId,
          addedBy: sketchId === A_FIRST ? MEMBER_A : MEMBER_B,
          revision: "rev2",
          kind: "entry",
          hideCode: false,
          gistCloneNotice: true,
        },
        NOW
      );
    expect(await program()).toEqual([true, [A_FIRST]]);
  });

  it("主催だけが選べ、選んだものは主催にだけ見える", async () => {
    expect(await choose([B_FIRST], MEMBER_A)).toBe(false);
    expect(await program()).toEqual([false, DEFAULT]);
    await choose([B_FIRST]);
    expect(await program(MEMBER_A)).toEqual([false, DEFAULT]);
    expect(await program(OUTSIDER)).toEqual([false, DEFAULT]);
  });
});

describe("並びと長さの本文 (parseEntryArrangement)", () => {
  it("片方だけでも読める", () => {
    expect(parseEntryArrangement({ order: [PICK] })).toEqual({
      order: [PICK],
      seconds: {},
    });
    expect(
      parseEntryArrangement({ seconds: { [PICK]: 5, [A_FIRST]: null } })
    ).toEqual({ order: null, seconds: { [PICK]: 5, [A_FIRST]: null } });
    for (const program of [null, [], [PICK]])
      expect(parseEntryArrangement({ program }).program).toEqual(program);
  });

  it.each([
    {},
    { order: [PICK, PICK] },
    { order: "x" },
    { program: [PICK, PICK] },
    { program: "x" },
    { seconds: { [PICK]: 4 } },
    { seconds: { [PICK]: 3601 } },
    { seconds: { [PICK]: 1.5 } },
    { seconds: { [PICK]: "30" } },
    { seconds: { "bad id": 30 } },
  ])("%j は断る", (body) => {
    expect(() => parseEntryArrangement(body)).toThrow(StudioInputError);
  });
});

describe("上演の案内と、映した作品 (#1451)", () => {
  const planned = {
    venue: "城の広場",
    startsAt: NOW,
    endsAt: NOW + 1000,
    state: "planned",
  };
  const save = (body: unknown, by = HOST, studioId = STUDIO) =>
    setCollectionShow(db, studioId, COLLECTION, by, parseShowChange(body));
  const page = async (viewerId: number | null) => {
    const found = (await loadStudioPage(db, STUDIO, viewerId))?.collections[0];
    return {
      show: found?.collection.show,
      shown: (found?.entries ?? [])
        .filter(({ shown }) => shown)
        .map(({ sketch }) => sketch.id),
    };
  };

  beforeEach(() => {
    sqlite.exec("UPDATE studio_collections SET hosts_only = 0");
  });

  it("予定を過ぎても上演したことにせず、書いた作品だけが外の人にも見える", async () => {
    const before = records();
    // 今回映す作品 (#1112) は、上演したと書いても主催のほかには見えない。
    await arrangeEntries(db, STUDIO, COLLECTION, HOST, {
      order: null,
      seconds: {},
      program: [A_FIRST, B_FIRST],
    });
    expect(await save({ show: planned })).toBe(true);
    expect(await page(null)).toEqual({ show: planned, shown: [] });
    const show = readShow(JSON.stringify(planned))!;
    expect(
      [NOW - 1, NOW, NOW + 1000, NOW + 1001].map((at) => showPhase(show, at))
    ).toEqual(["upcoming", "during", "during", "past"]);
    expect(showPhase({ ...show, endsAt: null }, NOW)).toBe("past");

    const held = { ...planned, state: "held" };
    expect(await save({ show: held, shown: [B_FIRST, A_SECOND] })).toBe(true);
    expect(await page(null)).toEqual({
      show: held,
      shown: [B_FIRST, A_SECOND],
    });
    expect(records()).toEqual(before);

    // 限定公開に戻した作品と、取り下げた作品は出ない。
    sqlite.exec(
      `UPDATE sketches SET visibility = 'unlisted' WHERE id = '${B_FIRST}'`
    );
    sqlite.exec(`DELETE FROM studio_entries WHERE sketch_id = '${A_SECOND}'`);
    expect((await page(null)).shown).toEqual([]);
    expect((await page(MEMBER_A)).shown).toEqual([B_FIRST]);

    // 中止に直すと、映した記録も消える。
    await save({ show: { ...planned, state: "canceled" }, shown: [B_FIRST] });
    expect((await page(HOST)).shown).toEqual([]);
    await save({ show: null });
    expect(await page(HOST)).toEqual({ show: null, shown: [] });
  });

  it("主催だけが書け、運営が制限したスタジオでは会場を出さない", async () => {
    expect(await save({ show: planned }, MEMBER_A)).toBe(false);
    expect(await save({ show: planned }, MEMBER_A, OTHER_STUDIO)).toBe(false);
    expect((await page(HOST)).show).toBeNull();
    await save({ show: planned });
    sqlite.exec("UPDATE studios SET moderation_hold = 'hidden'");
    expect((await page(null)).show?.venue).toBe("");
    expect((await page(HOST)).show?.venue).toBe("城の広場");
  });

  it("読めない案内は断る", () => {
    for (const body of [
      {},
      { show: { ...planned, startsAt: null } },
      { show: { ...planned, endsAt: NOW - 1 } },
      { show: { ...planned, state: "past" } },
      { show: { ...planned, venue: "あ".repeat(201) } },
      { show: { ...planned, state: "held" } },
      { show: { ...planned, state: "held" }, shown: ["x"] },
    ])
      expect(() => parseShowChange(body)).toThrow(StudioInputError);
  });
});
