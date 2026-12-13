/**
 * コレクションの「作業中を見せ合う」の設定の読み書き (#859 / ADR 0131 の段階 2)。
 *
 * 作成・編集で書き、読み出し (スタジオのページ・出し先の候補) と複製に載ること、参加の画面の
 * 告知に使う `studioSharesWork` が準備中のコレクションを数えないことを、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import type { CollectionInput } from "../src/lib/studios/studio";
import {
  createCollection,
  duplicateStudio,
  listSubmitTargets,
  loadStudioPage,
  studioSharesWork,
  updateCollection,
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

const STUDIO = "studio-share-01";
const HOST = 1;
const MEMBER = 2;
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
});

function input(fields: Partial<CollectionInput> = {}): CollectionInput {
  return {
    title: "第 1 回",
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
    ...fields,
  };
}

describe("作業中を見せ合う設定の書き込みと読み出し", () => {
  it("作成で書き、編集で切り替えられ、スタジオのページと出し先の候補に載る", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      input({ shareWork: true }),
      NOW
    );
    expect(created?.shareWork).toBe(true);

    const page = await loadStudioPage(db, STUDIO, MEMBER);
    expect(
      page?.collections.map(({ collection }) => collection.shareWork)
    ).toEqual([true]);
    const [target] = await listSubmitTargets(db, MEMBER, null);
    expect(target).toMatchObject({ shareWork: true });

    expect(
      await updateCollection(
        db,
        STUDIO,
        created?.id ?? "",
        HOST,
        input({ shareWork: false }),
        NOW
      )
    ).toBe(true);
    const [after] = await listSubmitTargets(db, MEMBER, null);
    expect(after).toMatchObject({ shareWork: false });
  });

  it("複製で写す", async () => {
    await createCollection(db, STUDIO, HOST, input({ shareWork: true }), NOW);
    await createCollection(db, STUDIO, HOST, input({ title: "第 2 回" }), NOW);
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    const flags = sqlite
      .prepare(
        "SELECT share_work FROM studio_collections WHERE studio_id = ? ORDER BY position"
      )
      .all(copy?.studio.id ?? "")
      .map((row) => row.share_work);
    expect(flags).toEqual([1, 0]);
  });
});

describe("studioSharesWork (参加の画面の告知)", () => {
  it("見せ合うコレクションが無ければ false", async () => {
    await createCollection(db, STUDIO, HOST, input(), NOW);
    expect(await studioSharesWork(db, STUDIO)).toBe(false);
  });

  it("準備中でない見せ合うコレクションがあれば true", async () => {
    await createCollection(db, STUDIO, HOST, input(), NOW);
    await createCollection(db, STUDIO, HOST, input({ shareWork: true }), NOW);
    expect(await studioSharesWork(db, STUDIO)).toBe(true);
  });

  it("準備中のコレクションは数えない (メンバーにはまだ見えない)", async () => {
    await createCollection(
      db,
      STUDIO,
      HOST,
      input({ shareWork: true, draft: true }),
      NOW
    );
    expect(await studioSharesWork(db, STUDIO)).toBe(false);
  });

  it("ほかのスタジオのコレクションは数えない", async () => {
    sqlite.exec(
      `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       VALUES ('studio-other-01', ${HOST}, 'o', '', 'token2', 0, 0)`
    );
    sqlite.exec(
      `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
       VALUES ('studio-other-01', ${HOST}, 'host', 1)`
    );
    await createCollection(
      db,
      "studio-other-01",
      HOST,
      input({ shareWork: true }),
      NOW
    );
    expect(await studioSharesWork(db, STUDIO)).toBe(false);
  });
});
