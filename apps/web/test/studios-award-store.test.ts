/**
 * 出された作品の印と結果の発表の読み書き (#533 / ADR 0093)。
 *
 * 誰に見せるかは `access.ts` の `awardsShown`、並べ方は `award.ts` の `orderByAward` が持つが、
 * 作品の行を読む唯一の場所 `loadStudioPage` が見せない人に印を返さず並びも変えないこと、印の
 * 書き込みが主催とメンバーの出した行に限られること (表の CHECK も) を、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  duplicateStudio,
  loadStudioPage,
  publishResults,
  setEntryAward,
  unpublishResults,
  upsertEntry,
} from "../src/lib/studios/store";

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

const STUDIO = "studio-award-001";
const OTHER_STUDIO = "studio-award-002";
const COLLECTION = "collection-awd01";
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

function award(
  sketchId: string,
  label: string | null,
  rank = 1,
  by = HOST,
  studioId = STUDIO
): Promise<boolean> {
  return setEntryAward(
    db,
    studioId,
    COLLECTION,
    sketchId,
    by,
    label === null ? null : { label, rank }
  );
}

/** その人に見えるコレクションの作品を、並びの順に (作品 ID と印)。 */
async function seen(
  viewerId: number | null
): Promise<{ id: string; award: string | null }[]> {
  const page = await loadStudioPage(db, STUDIO, viewerId);
  const collection = page?.collections.find(
    (item) => item.collection.id === COLLECTION
  );
  return (collection?.entries ?? []).map((item) => ({
    id: item.sketch.id,
    award:
      item.award === null ? null : `${item.award.label}:${item.award.rank}`,
  }));
}

function published(): unknown {
  return sqlite
    .prepare(
      "SELECT results_published_at, hosts_only FROM studio_collections WHERE id = ?"
    )
    .get(COLLECTION);
}

describe("印を付ける (setEntryAward)", () => {
  it("主催はメンバーの出した行に付けられ、外せる", async () => {
    expect(await award(B_FIRST, "最優秀賞")).toBe(true);
    expect(
      sqlite
        .prepare(
          "SELECT award, award_rank FROM studio_entries WHERE sketch_id = ?"
        )
        .get(B_FIRST)
    ).toEqual({ award: "最優秀賞", award_rank: 1 });
    expect(await award(B_FIRST, null)).toBe(true);
    expect(
      sqlite
        .prepare(
          "SELECT award, award_rank FROM studio_entries WHERE sketch_id = ?"
        )
        .get(B_FIRST)
    ).toEqual({ award: null, award_rank: null });
  });

  it("メンバー・ほかのスタジオの主催は付けられない", async () => {
    expect(await award(B_FIRST, "最優秀賞", 1, MEMBER_A)).toBe(false);
    // MEMBER_A はほかのスタジオの主催。そのスタジオの ID で来ても、このコレクションには届かない。
    expect(await award(B_FIRST, "最優秀賞", 1, MEMBER_A, OTHER_STUDIO)).toBe(
      false
    );
  });

  it("ピックと、出されていない作品には付けられない", async () => {
    expect(await award(PICK, "最優秀賞")).toBe(false);
    expect(await award("SketchMissing001", "最優秀賞")).toBe(false);
  });

  it("表の CHECK がピック・片方だけ・長すぎる印・範囲の外の並び順を断る", () => {
    const write =
      (sketchId: string, label: string | null, rank: unknown) => () =>
        sqlite
          .prepare(
            "UPDATE studio_entries SET award = ?, award_rank = ? WHERE sketch_id = ?"
          )
          .run(label, rank as SQLInputValue, sketchId);
    expect(write(PICK, "賞", 1)).toThrow(/CHECK/);
    expect(write(B_FIRST, "賞", null)).toThrow(/CHECK/);
    expect(write(B_FIRST, null, 1)).toThrow(/CHECK/);
    expect(write(B_FIRST, "あ".repeat(21), 1)).toThrow(/CHECK/);
    expect(write(B_FIRST, "賞", 0)).toThrow(/CHECK/);
    expect(write(B_FIRST, "賞", 100)).toThrow(/CHECK/);
    expect(write(B_FIRST, "あ".repeat(20), 99)).not.toThrow();
  });

  it("出し直しても印は残る", async () => {
    await award(B_FIRST, "入選", 3);
    expect(
      await upsertEntry(
        db,
        {
          collectionId: COLLECTION,
          sketchId: B_FIRST,
          addedBy: MEMBER_B,
          revision: "rev2",
          kind: "entry",
          hideCode: false,
          gistCloneNotice: false,
        },
        NOW
      )
    ).toBe(true);
    expect(
      sqlite
        .prepare(
          "SELECT award, award_rank, added_revision FROM studio_entries WHERE sketch_id = ?"
        )
        .get(B_FIRST)
    ).toEqual({ award: "入選", award_rank: 3, added_revision: "rev2" });
  });
});

describe("スタジオのページの印と並び (loadStudioPage)", () => {
  beforeEach(async () => {
    // 主催だけでないコレクションで見比べる (主催だけだとメンバーには他人の行がそもそも見えない)。
    sqlite.exec(
      `UPDATE studio_collections SET hosts_only = 0 WHERE id = '${COLLECTION}'`
    );
    await award(A_SECOND, "入選", 2);
    await award(B_FIRST, "最優秀賞", 1);
  });

  const ORIGINAL = [PICK, A_FIRST, B_FIRST, A_SECOND];

  it("発表の前は、主催にだけ印が見え、印の順に先頭へ並ぶ", async () => {
    expect(await seen(HOST)).toEqual([
      { id: B_FIRST, award: "最優秀賞:1" },
      { id: A_SECOND, award: "入選:2" },
      { id: PICK, award: null },
      { id: A_FIRST, award: null },
    ]);
  });

  it("発表の前は、メンバーにも非所属者にも印を返さず、並びも変えない", async () => {
    for (const viewer of [MEMBER_A, MEMBER_B, OUTSIDER, null]) {
      const rows = await seen(viewer);
      expect(rows.map((row) => row.id)).toEqual(ORIGINAL);
      expect(rows.every((row) => row.award === null)).toBe(true);
    }
  });

  it("発表すると、行が見える人に印が見えて印の順に並ぶ。伏せると戻る", async () => {
    expect(await publishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(true);
    for (const viewer of [MEMBER_A, OUTSIDER, null]) {
      expect(await seen(viewer)).toEqual([
        { id: B_FIRST, award: "最優秀賞:1" },
        { id: A_SECOND, award: "入選:2" },
        { id: PICK, award: null },
        { id: A_FIRST, award: null },
      ]);
    }
    expect(await unpublishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(
      true
    );
    expect((await seen(MEMBER_A)).map((row) => row.id)).toEqual(ORIGINAL);
  });

  it("同じ並び順の印どうしは今の順 (出した順) のまま", async () => {
    await award(A_FIRST, "入選", 2);
    expect((await seen(HOST)).map((row) => row.id)).toEqual([
      B_FIRST,
      A_FIRST,
      A_SECOND,
      PICK,
    ]);
  });
});

describe("結果の発表 (publishResults / unpublishResults)", () => {
  it("発表すると時刻が入り、主催だけも外れる。伏せても主催だけには戻さない", async () => {
    expect(published()).toEqual({ results_published_at: null, hosts_only: 1 });
    expect(await publishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(true);
    expect(published()).toEqual({ results_published_at: NOW, hosts_only: 0 });
    expect(await unpublishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(
      true
    );
    expect(published()).toEqual({ results_published_at: null, hosts_only: 0 });
  });

  it("主催だけのコレクションも、発表すれば他人の作品と印がメンバーに見える", async () => {
    await award(B_FIRST, "最優秀賞", 1);
    expect((await seen(MEMBER_A)).map((row) => row.id)).toEqual([
      PICK,
      A_FIRST,
      A_SECOND,
    ]);
    await publishResults(db, STUDIO, COLLECTION, HOST, NOW);
    expect((await seen(MEMBER_A))[0]).toEqual({
      id: B_FIRST,
      award: "最優秀賞:1",
    });
  });

  it("主催でなければ発表も伏せもできず、既にその状態なら false", async () => {
    expect(await publishResults(db, STUDIO, COLLECTION, MEMBER_A, NOW)).toBe(
      false
    );
    expect(await unpublishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(
      false
    );
    expect(await publishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(true);
    expect(await publishResults(db, STUDIO, COLLECTION, HOST, NOW)).toBe(false);
    expect(await unpublishResults(db, STUDIO, COLLECTION, MEMBER_A, NOW)).toBe(
      false
    );
  });

  it("複製では発表の状態を写さない", async () => {
    await publishResults(db, STUDIO, COLLECTION, HOST, NOW);
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    expect(
      sqlite
        .prepare(
          "SELECT results_published_at FROM studio_collections WHERE studio_id = ?"
        )
        .all(copy?.studio.id ?? "")
    ).toEqual([{ results_published_at: null }]);
  });
});
