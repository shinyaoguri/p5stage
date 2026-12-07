/**
 * エディタから出すときの出し先の候補 (#277 / ADR 0059)。
 *
 * 所属するスタジオの受付中のコレクションだけを返すこと (準備中は主催にだけ)、
 * 作品の置かれている行を添えること、並びと上限を、`node:sqlite` に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  listSubmitTargets,
  SUBMIT_TARGET_LIMIT,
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
  // 系譜は再帰の CTE (`WITH RECURSIVE … SELECT`) で読む。
  const isRead = (sql: string) => /^\s*(?:SELECT|WITH)/i.test(sql);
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

const STUDIO = "studio-submit01";
const LATER = "studio-submit02";
const ARCHIVED = "studio-submit03";
const FOREIGN = "studio-submit04";
const HOST = 1;
const MEMBER = 2;
const OUTSIDER = 3;
const SKETCH = "MemberSketch0001";
const OTHER_SKETCH = "MemberSketch0002";

let sqlite: DatabaseSync;
let db: D1Database;

function collection(
  id: string,
  studioId: string,
  position: number,
  draft = 0
): void {
  sqlite.exec(
    `INSERT INTO studio_collections (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES ('${id}', '${studioId}', '${id}', '', ${position}, NULL, ${draft}, 0, 0)`
  );
}

function entry(
  collectionId: string,
  sketchId: string,
  kind: "entry" | "pick",
  addedBy: number
): void {
  sqlite.exec(
    `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
     VALUES ('${collectionId}', '${sketchId}', ${addedBy}, 50, 'rev1', '${kind}')`
  );
}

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
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, default_license, archived_at, created_at, updated_at) VALUES
       ('${STUDIO}', ${HOST}, 'S', '', 'token1', 'unlisted', 'MIT', NULL, 0, 0),
       ('${LATER}', ${HOST}, 'L', '', 'token2', 'members', NULL, NULL, 0, 0),
       ('${ARCHIVED}', ${HOST}, 'A', '', 'token3', 'members', NULL, 99, 0, 0),
       ('${FOREIGN}', ${OUTSIDER}, 'F', '', 'token4', 'unlisted', NULL, NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER}, 'member', 2),
       ('${LATER}', ${HOST}, 'host', 1),
       ('${LATER}', ${MEMBER}, 'member', 5),
       ('${ARCHIVED}', ${HOST}, 'host', 1),
       ('${ARCHIVED}', ${MEMBER}, 'member', 9),
       ('${FOREIGN}', ${OUTSIDER}, 'host', 1)`
  );
  collection("s-second", STUDIO, 1);
  collection("s-first", STUDIO, 0);
  collection("s-draft", STUDIO, 2, 1);
  collection("later-1", LATER, 0);
  collection("archived-1", ARCHIVED, 0);
  collection("foreign-1", FOREIGN, 0);
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at) VALUES
       ('${SKETCH}', ${MEMBER}, 'gist-1', 's', 'unlisted', 'rev2', 0, 0),
       ('${OTHER_SKETCH}', ${MEMBER}, 'gist-2', 'o', 'unlisted', 'rev1', 0, 0)`
  );
});

describe("listSubmitTargets", () => {
  it("所属していて受付中のスタジオの、見えるコレクションだけを並べる", async () => {
    const rows = await listSubmitTargets(db, MEMBER, null);
    // 受付を閉じたスタジオ・所属していないスタジオ・準備中のコレクションは並べない。
    // 参加した新しい順 (LATER が先)、スタジオの中は並び順。
    expect(rows.map((row) => row.collectionId)).toEqual([
      "later-1",
      "s-first",
      "s-second",
    ]);
    expect(rows[1]).toMatchObject({
      studioId: STUDIO,
      studioTitle: "S",
      studioVisibility: "unlisted",
      studioLicense: "MIT",
      role: "member",
      joinedAt: 2,
      draft: false,
      hostsOnly: false,
      existing: null,
    });
  });

  it("準備中のコレクションは主催に返す", async () => {
    const rows = await listSubmitTargets(db, HOST, null);
    expect(rows.map((row) => row.collectionId)).toEqual([
      // 参加した時刻が同じなら ID の大きい順。
      "later-1",
      "s-first",
      "s-second",
      "s-draft",
    ]);
    expect(rows.find((row) => row.collectionId === "s-draft")).toMatchObject({
      role: "host",
      draft: true,
    });
  });

  it("その作品が置かれている行だけを添える", async () => {
    entry("s-first", SKETCH, "entry", MEMBER);
    entry("s-second", OTHER_SKETCH, "entry", MEMBER);
    entry("foreign-1", SKETCH, "pick", OUTSIDER);
    const rows = await listSubmitTargets(db, MEMBER, SKETCH);
    expect(
      rows.find((row) => row.collectionId === "s-first")?.existing
    ).toEqual({ kind: "entry", addedRevision: "rev1", addedAt: 50 });
    // 別の作品の行は添えない。
    expect(
      rows.find((row) => row.collectionId === "s-second")?.existing
    ).toBeNull();
    expect(rows).toHaveLength(3);
  });

  it(`${SUBMIT_TARGET_LIMIT} 件で切る`, async () => {
    for (let i = 0; i < SUBMIT_TARGET_LIMIT + 5; i += 1) {
      collection(`bulk-${String(i).padStart(4, "0")}`, STUDIO, 10 + i);
    }
    const rows = await listSubmitTargets(db, MEMBER, null);
    expect(rows).toHaveLength(SUBMIT_TARGET_LIMIT);
  });
});
