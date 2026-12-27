/**
 * コレクションの進み具合の読み出し (#275 / ADR 0057)。
 *
 * 主催だけが読めること (SQL の条件でも確かめる)、並べるのはメンバーが出した作品だけで
 * ピックは並べないこと、作品ごとの版を新しい順に引くことを、`node:sqlite` に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  loadCollectionProgress,
  PROGRESS_ENTRY_LIMIT,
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

const STUDIO = "studio-progress1";
const OTHER_STUDIO = "studio-progress2";
const COLLECTION = "collection-prog01";
const HOST = 1;
const MEMBER_A = 2;
const MEMBER_B = 3;
const OUTSIDER = 4;
const A_WORK = "SketchByMemberA1";
const B_WORK = "SketchByMemberB1";
const HOST_PICK = "SketchByHost0001";
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(async () => {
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
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at) VALUES
       ('${STUDIO}', ${HOST}, 't', '', 'token1', 'members', 0, 0),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'o', '', 'token2', 'members', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER_A}, 'member', 2),
       ('${STUDIO}', ${MEMBER_B}, 'member', 3),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 1)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, hosts_only, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '課題', '', 0, ${NOW}, 0, 0, 0, 0)`
  );
  for (const [id, owner] of [
    [A_WORK, MEMBER_A],
    [B_WORK, MEMBER_B],
    [HOST_PICK, HOST],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', 'unlisted', 'rev', 0, 0)`
    );
  }
  // A の作品は 3 つの版を持つ。B の作品は 1 つ。
  sqlite.exec(
    `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES
       ('gist-${A_WORK}', 'a1', ${NOW - 300}),
       ('gist-${A_WORK}', 'a2', ${NOW - 200}),
       ('gist-${A_WORK}', 'a3', ${NOW + 100}),
       ('gist-${B_WORK}', 'b1', ${NOW - 50})`
  );
  for (const [sketchId, addedBy, kind, revision] of [
    [B_WORK, MEMBER_B, "entry", "b1"],
    [A_WORK, MEMBER_A, "entry", "a2"],
    [HOST_PICK, HOST, "pick", "rev"],
  ] as const) {
    await upsertEntry(
      db,
      {
        collectionId: COLLECTION,
        sketchId,
        addedBy,
        revision,
        kind,
        hideCode: false,
        gistCloneNotice: false,
      },
      NOW - 100
    );
  }
});

const load = (viewerId: number, studioId = STUDIO, sketchId?: string) =>
  loadCollectionProgress(db, studioId, COLLECTION, viewerId, {
    revisionLimit: 31,
    ...(sketchId === undefined ? {} : { sketchId }),
  });

describe("loadCollectionProgress", () => {
  it("主催には、メンバーが出した作品を出した人の順に返す (ピックは並べない)", async () => {
    const progress = await load(HOST);
    expect(progress?.collection.deadlineAt).toBe(NOW);
    expect(
      progress?.entries.map((item) => [
        item.addedByLogin,
        item.entry.sketchId,
        item.entry.addedRevision,
      ])
    ).toEqual([
      ["member-a", A_WORK, "a2"],
      ["member-b", B_WORK, "b1"],
    ]);
    expect(progress?.truncated).toBe(false);
  });

  it("引っ込めた回の版は、出した版を除いて並べない (#1499)", async () => {
    sqlite.exec(
      `INSERT INTO sketch_edit_sessions
         (sketch_id, seq, revision, sealed_after, sealed_through, hidden_at)
       VALUES ('${A_WORK}', 1, 'a2', NULL, ${NOW - 200}, 1)`
    );
    const progress = await load(HOST);
    expect(
      progress?.entries[0]?.revisions.map((item) => item.revision)
    ).toEqual(["a3", "a2"]);
  });

  it("作品ごとの版を新しい順に、上限の数だけ引く", async () => {
    const progress = await load(HOST);
    expect(
      progress?.entries[0]?.revisions.map((item) => item.revision)
    ).toEqual(["a3", "a2", "a1"]);
    const limited = await loadCollectionProgress(db, STUDIO, COLLECTION, HOST, {
      revisionLimit: 2,
    });
    expect(limited?.entries[0]?.revisions.map((item) => item.revision)).toEqual(
      ["a3", "a2"]
    );
  });

  it("付け直された旧い版は並べず、出した版だけは旧い ID で残す (#1183)", async () => {
    sqlite.exec(
      `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
       VALUES ('gist-${A_WORK}', ${MEMBER_A}, 'a1', 0)`
    );
    // a2 (出した版) と a3 を、同じ時刻のまま付け直した。
    sqlite.exec(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES
         ('gist-${A_WORK}', 'a2x', ${NOW - 200}),
         ('gist-${A_WORK}', 'a3x', ${NOW + 100})`
    );
    sqlite.exec(
      `INSERT INTO gist_revision_aliases (gist_id, revision, replaced_by) VALUES
         ('gist-${A_WORK}', 'a2', 'a2x'), ('gist-${A_WORK}', 'a3', 'a3x')`
    );
    const revisions = (await load(HOST))?.entries[0]?.revisions.map(
      (item) => item.revision
    );
    expect(revisions).not.toContain("a3");
    expect([...(revisions ?? [])].sort()).toEqual(["a1", "a2", "a2x", "a3x"]);
  });

  it("作品を指せば、その行だけを返す。出されていない作品なら行は無い", async () => {
    const one = await load(HOST, STUDIO, B_WORK);
    expect(one?.entries.map((item) => item.entry.sketchId)).toEqual([B_WORK]);
    // ピックは進み具合の行ではない。
    expect((await load(HOST, STUDIO, HOST_PICK))?.entries).toEqual([]);
  });

  it("メンバー・非所属者には null", async () => {
    expect(await load(MEMBER_A)).toBeNull();
    expect(await load(OUTSIDER)).toBeNull();
  });

  it("別のスタジオの主催が、自分のスタジオの ID でこのコレクションを引いても null", async () => {
    expect(await load(OUTSIDER, OTHER_STUDIO)).toBeNull();
  });

  it("削除した作品は並べない", async () => {
    sqlite.exec(
      `UPDATE sketches SET deleted_at = ${NOW} WHERE id = '${B_WORK}'`
    );
    const progress = await load(HOST);
    expect(progress?.entries.map((item) => item.entry.sketchId)).toEqual([
      A_WORK,
    ]);
  });

  it(`並べる作品は ${PROGRESS_ENTRY_LIMIT} まで`, async () => {
    for (let index = 0; index < PROGRESS_ENTRY_LIMIT; index += 1) {
      const id = `SketchExtra${String(index).padStart(5, "0")}`;
      sqlite.exec(
        `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
         VALUES ('${id}', ${MEMBER_A}, NULL, '${id}', 'unlisted', 'rev', 0, 0)`
      );
      sqlite.exec(
        `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind, exposed, hide_code)
         VALUES ('${COLLECTION}', '${id}', ${MEMBER_A}, ${NOW}, 'rev', 'entry', 0, 0)`
      );
    }
    const progress = await load(HOST);
    expect(progress?.entries).toHaveLength(PROGRESS_ENTRY_LIMIT);
    expect(progress?.truncated).toBe(true);
    // Gist の無い作品は版も無い。
    expect(progress?.entries.at(-1)?.revisions).toEqual([]);
  });
});
