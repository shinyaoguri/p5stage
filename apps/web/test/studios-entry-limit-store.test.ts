/**
 * 1 人が出せる作品の数の上限の読み書き (#531 / ADR 0091)。
 *
 * 判定は `access.ts` の `entryLimitReached` / `canAddEntry` が持つが、出す (`upsertEntry`) は
 * SQL の同じ文の中で数えて上限を守る (判定と書き込みの間にもう 1 つ出されても越えない)。
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる。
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

const STUDIO = "studio-limit-001";
const COLLECTION = "collection-limt1";
const HOST = 1;
const MEMBER = 2;
const OTHER = 3;
const WORKS = ["SketchByMember01", "SketchByMember02", "SketchByMember03"];
const OTHER_WORK = "SketchByOther001";
const HOST_WORK = "SketchByHost0001";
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
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OTHER}, 'other', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER}, 'member', 2),
       ('${STUDIO}', ${OTHER}, 'member', 3)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, hosts_only,
        entry_limit, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '1 人 2 作品', '', 0, NULL, 0, 0, 2, 0, 0)`
  );
  for (const [id, owner] of [
    ...WORKS.map((work) => [work, MEMBER] as const),
    [OTHER_WORK, OTHER],
    [HOST_WORK, HOST],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', 'public', 'rev', 0, 0)`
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

function setLimit(limit: number | null): void {
  sqlite.exec(
    `UPDATE studio_collections SET entry_limit = ${limit ?? "NULL"} WHERE id = '${COLLECTION}'`
  );
}

describe("出す (upsertEntry) は上限を SQL でも守る", () => {
  it("上限ちょうどまで出せて、その次は断る", async () => {
    expect(await add(WORKS[0] ?? "", MEMBER, "entry")).toBe(true);
    expect(await add(WORKS[1] ?? "", MEMBER, "entry")).toBe(true);
    expect(await add(WORKS[2] ?? "", MEMBER, "entry")).toBe(false);
  });

  it("上限に達していても、出している作品は出し直せる", async () => {
    await add(WORKS[0] ?? "", MEMBER, "entry");
    await add(WORKS[1] ?? "", MEMBER, "entry");
    expect(await add(WORKS[0] ?? "", MEMBER, "entry")).toBe(true);
  });

  it("数えるのは出した本人ごと。ほかのメンバーの分と主催のピックは数えない", async () => {
    await add(HOST_WORK, HOST, "pick");
    await add(WORKS[0] ?? "", HOST, "pick");
    await add(OTHER_WORK, OTHER, "entry");
    expect(await add(WORKS[1] ?? "", MEMBER, "entry")).toBe(true);
    expect(await add(WORKS[2] ?? "", MEMBER, "entry")).toBe(true);
  });

  it("主催は上限に縛られずにピックを置ける", async () => {
    setLimit(1);
    expect(await add(HOST_WORK, HOST, "pick")).toBe(true);
    expect(await add(OTHER_WORK, HOST, "pick")).toBe(true);
  });

  it("上限を後から下げると、超えている分は残し、新しく出すのだけを断る", async () => {
    await add(WORKS[0] ?? "", MEMBER, "entry");
    await add(WORKS[1] ?? "", MEMBER, "entry");
    setLimit(1);
    expect(await add(WORKS[2] ?? "", MEMBER, "entry")).toBe(false);
    expect(await add(WORKS[1] ?? "", MEMBER, "entry")).toBe(true);
    const count = sqlite
      .prepare("SELECT COUNT(*) AS n FROM studio_entries WHERE added_by = ?")
      .get(MEMBER);
    expect(count?.n).toBe(2);
  });

  it("上限なしなら何作品でも出せる", async () => {
    setLimit(null);
    for (const work of WORKS) {
      expect(await add(work, MEMBER, "entry")).toBe(true);
    }
  });
});

describe("設定と数の読み出し", () => {
  it("出す判定に、上限・自分の数・その作品を出しているかが載る", async () => {
    await add(WORKS[0] ?? "", MEMBER, "entry");
    await add(HOST_WORK, HOST, "pick");
    expect(
      await getEntryContext(db, COLLECTION, MEMBER, WORKS[0] ?? "")
    ).toMatchObject({ entryLimit: 2, ownEntries: 1, entered: true });
    expect(
      await getEntryContext(db, COLLECTION, MEMBER, WORKS[1] ?? "")
    ).toMatchObject({ entryLimit: 2, ownEntries: 1, entered: false });
  });

  it("出し先の候補に、上限と自分の数が載る", async () => {
    await add(WORKS[0] ?? "", MEMBER, "entry");
    const [target] = await listSubmitTargets(db, MEMBER, WORKS[1] ?? "");
    expect(target).toMatchObject({ entryLimit: 2, ownEntries: 1 });
  });

  it("作成で上限を書き、複製で写す", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      {
        title: "1 人 1 作品",
        description: "",
        deadlineAt: null,
        draft: false,
        hostsOnly: false,
        templateSketchId: null,
        opensAt: null,
        closeAtDeadline: false,
        entryLimit: 1,
        publicOnly: false,
        shareWork: false,
      },
      NOW
    );
    expect(created?.entryLimit).toBe(1);
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    const limits = sqlite
      .prepare(
        "SELECT entry_limit FROM studio_collections WHERE studio_id = ? ORDER BY position"
      )
      .all(copy?.studio.id ?? "")
      .map((row) => row.entry_limit);
    expect(limits).toEqual([2, 1]);
  });
});
