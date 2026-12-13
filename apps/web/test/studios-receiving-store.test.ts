/**
 * コレクションの受付の開始と、締切で受付を止める選択の読み書き (#530 / ADR 0089)。
 *
 * 判定は `access.ts` の `receivingState` が持つが、出す (`upsertEntry`) と取り下げる
 * (`deleteEntry`) は SQL の条件でも同じ規則を守る (判定と書き込みの間に主催が設定を
 * 変えても、書き込みの側で断る)。Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  createCollection,
  deleteEntry,
  duplicateStudio,
  getEntryContext,
  listSubmitTargets,
  loadStudioPage,
  updateCollection,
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

const STUDIO = "studio-receive01";
const COLLECTION = "collection-recv1";
const HOST = 1;
const MEMBER = 2;
const WORK = "SketchByMember01";
const HOST_WORK = "SketchByHost0001";
const OPENS = 1_800_000_000_000;
const DEADLINE = OPENS + 60_000;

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
        opens_at, close_at_deadline, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', 'コンテスト', '', 0, ${DEADLINE}, 0, 0,
             ${OPENS}, 1, 0, 0)`
  );
  for (const [id, owner] of [
    [WORK, MEMBER],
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
  kind: "entry" | "pick",
  now: number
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
    now
  );
}

function setClose(close: boolean): void {
  sqlite.exec(
    `UPDATE studio_collections SET close_at_deadline = ${close ? 1 : 0} WHERE id = '${COLLECTION}'`
  );
}

describe("出す (upsertEntry) は受付の期間を SQL でも守る", () => {
  it("メンバーは開始の前に出せず、開始ちょうどから出せる", async () => {
    expect(await add(WORK, MEMBER, "entry", OPENS - 1)).toBe(false);
    expect(await add(WORK, MEMBER, "entry", OPENS)).toBe(true);
  });

  it("締切ちょうどは出し直せて、過ぎたら出し直せない", async () => {
    expect(await add(WORK, MEMBER, "entry", OPENS)).toBe(true);
    expect(await add(WORK, MEMBER, "entry", DEADLINE)).toBe(true);
    expect(await add(WORK, MEMBER, "entry", DEADLINE + 1)).toBe(false);
    const row = sqlite
      .prepare("SELECT added_at FROM studio_entries WHERE sketch_id = ?")
      .get(WORK);
    expect(row?.added_at).toBe(DEADLINE);
  });

  it("止めない設定なら締切の後も出せる (今の柔らかい締切)", async () => {
    setClose(false);
    expect(await add(WORK, MEMBER, "entry", DEADLINE + 1)).toBe(true);
  });

  it("主催のピックは開始の前も締切の後も置ける", async () => {
    expect(await add(HOST_WORK, HOST, "pick", OPENS - 1)).toBe(true);
    expect(await add(WORK, HOST, "pick", DEADLINE + 1)).toBe(true);
  });
});

describe("取り下げる (deleteEntry) は締切で止めたコレクションの締切後を断る", () => {
  beforeEach(async () => {
    expect(await add(WORK, MEMBER, "entry", OPENS)).toBe(true);
  });

  it("メンバーは締切ちょうどまでは取り下げられる", async () => {
    expect(await deleteEntry(db, COLLECTION, WORK, MEMBER, DEADLINE)).toBe(
      true
    );
  });

  it("メンバーは締切の後は取り下げられない", async () => {
    expect(await deleteEntry(db, COLLECTION, WORK, MEMBER, DEADLINE + 1)).toBe(
      false
    );
  });

  it("主催は締切の後も外せる", async () => {
    expect(await deleteEntry(db, COLLECTION, WORK, HOST, DEADLINE + 1)).toBe(
      true
    );
  });

  it("止めない設定なら、メンバーは締切の後も取り下げられる", async () => {
    setClose(false);
    expect(await deleteEntry(db, COLLECTION, WORK, MEMBER, DEADLINE + 1)).toBe(
      true
    );
  });
});

describe("設定の読み書き", () => {
  it("作成・更新で受付の開始と止める選択を書き、読むときに返す", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      {
        title: "第 2 回",
        description: "",
        deadlineAt: DEADLINE,
        draft: false,
        hostsOnly: false,
        templateSketchId: null,
        opensAt: OPENS,
        closeAtDeadline: true,
        entryLimit: null,
        publicOnly: false,
        shareWork: false,
      },
      0
    );
    expect(created).toMatchObject({ opensAt: OPENS, closeAtDeadline: true });

    expect(
      await updateCollection(
        db,
        STUDIO,
        created?.id ?? "",
        HOST,
        {
          title: "第 2 回",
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
        0
      )
    ).toBe(true);
    const page = await loadStudioPage(db, STUDIO, HOST);
    expect(
      page?.collections.find((item) => item.collection.id === created?.id)
        ?.collection
    ).toMatchObject({ opensAt: null, closeAtDeadline: false });
  });

  it("出す判定と出し先の候補に、受付の窓が載る", async () => {
    expect(await getEntryContext(db, COLLECTION, MEMBER, null)).toMatchObject({
      opensAt: OPENS,
      deadlineAt: DEADLINE,
      closeAtDeadline: true,
      entryLimit: null,
      publicOnly: false,
    });
    const [target] = await listSubmitTargets(db, MEMBER, WORK);
    expect(target).toMatchObject({
      opensAt: OPENS,
      deadlineAt: DEADLINE,
      closeAtDeadline: true,
      entryLimit: null,
      publicOnly: false,
    });
  });

  it("複製は受付の開始を締切と同じ幅でずらし、止める選択を写す", async () => {
    const week = 7 * 24 * 60 * 60 * 1000;
    // スタジオを作ったのは 0。2 週後に複製する。
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      2 * week
    );
    const row = sqlite
      .prepare(
        "SELECT opens_at, deadline_at, close_at_deadline FROM studio_collections WHERE studio_id = ?"
      )
      .get(copy?.studio.id ?? "");
    expect(row).toEqual({
      opens_at: OPENS + 2 * week,
      deadline_at: DEADLINE + 2 * week,
      close_at_deadline: 1,
    });
  });
});
