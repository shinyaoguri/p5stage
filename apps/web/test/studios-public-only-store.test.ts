/**
 * 「公開作品だけを受け付ける」コレクションの読み書き (#532 / ADR 0092)。
 *
 * 判定は `access.ts` の `publicOnlyBlocks` / `canAddEntry` が持つが、出す (`upsertEntry`) は
 * SQL の同じ文の中で作品の今の公開範囲を見て守る (判定と書き込みの間に作者が限定公開へ
 * 戻しても、書き込みの側で断る)。Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを
 * 全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  createCollection,
  duplicateStudio,
  getEntryContext,
  listSubmitTargets,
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

const STUDIO = "studio-public-01";
const COLLECTION = "collection-pub01";
const HOST = 1;
const MEMBER = 2;
const PUBLIC_WORK = "SketchPublic0001";
const UNLISTED_WORK = "SketchUnlisted01";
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
       (${MEMBER}, 'member', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER}, 'member', 2)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, hosts_only,
        public_only, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '公開作品だけ', '', 0, NULL, 0, 0, 1, 0, 0)`
  );
  for (const [id, visibility] of [
    [PUBLIC_WORK, "public"],
    [UNLISTED_WORK, "unlisted"],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${MEMBER}, 'gist-${id}', '${id}', '${visibility}', 'rev', 0, 0)`
    );
  }
});

async function add(
  sketchId: string,
  addedBy: number,
  kind: "entry" | "pick"
): Promise<boolean> {
  return upsertEntry(
    db,
    {
      collectionId: COLLECTION,
      sketchId,
      addedBy,
      revision: "rev",
      kind,
      hideCode: false,
      gistCloneNotice: false,
    },
    NOW
  );
}

function setVisibility(sketchId: string, visibility: string): void {
  sqlite.exec(
    `UPDATE sketches SET visibility = '${visibility}' WHERE id = '${sketchId}'`
  );
}

describe("出す (upsertEntry) は公開作品の条件を SQL でも守る", () => {
  it("メンバーは公開の作品を出せ、限定公開の作品は出せない", async () => {
    expect(await add(PUBLIC_WORK, MEMBER, "entry")).toBe(true);
    expect(await add(UNLISTED_WORK, MEMBER, "entry")).toBe(false);
  });

  it("出した後に限定公開へ戻しても行は残り、出し直しは断る", async () => {
    expect(await add(PUBLIC_WORK, MEMBER, "entry")).toBe(true);
    setVisibility(PUBLIC_WORK, "unlisted");
    expect(await add(PUBLIC_WORK, MEMBER, "entry")).toBe(false);
    const rows = sqlite
      .prepare("SELECT sketch_id FROM studio_entries WHERE collection_id = ?")
      .all(COLLECTION);
    expect(rows).toEqual([{ sketch_id: PUBLIC_WORK }]);
  });

  it("主催は限定公開の作品もピックとして置ける", async () => {
    expect(await add(UNLISTED_WORK, HOST, "pick")).toBe(true);
  });

  it("条件を外せば限定公開の作品も出せる", async () => {
    sqlite.exec(
      `UPDATE studio_collections SET public_only = 0 WHERE id = '${COLLECTION}'`
    );
    expect(await add(UNLISTED_WORK, MEMBER, "entry")).toBe(true);
  });
});

describe("設定の読み出し", () => {
  it("出す判定と出し先の候補に載る", async () => {
    expect(
      await getEntryContext(db, COLLECTION, MEMBER, UNLISTED_WORK)
    ).toMatchObject({ publicOnly: true });
    const [target] = await listSubmitTargets(db, MEMBER, UNLISTED_WORK);
    expect(target).toMatchObject({ publicOnly: true });
  });

  it("作成で書き、複製で写す", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      {
        title: "条件なし",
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
      },
      NOW
    );
    expect(created?.publicOnly).toBe(false);
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    const flags = sqlite
      .prepare(
        "SELECT public_only FROM studio_collections WHERE studio_id = ? ORDER BY position"
      )
      .all(copy?.studio.id ?? "")
      .map((row) => row.public_only);
    expect(flags).toEqual([1, 0]);
  });
});
