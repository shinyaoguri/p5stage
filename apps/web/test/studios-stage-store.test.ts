/**
 * コレクションに指定したステージの読み書き (#1432 / ADR 1432)。
 *
 * 指定・変更・解除・保つ・複製と、見る人ごとに出してよい情報を、`node:sqlite` に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  getCollectionStageId,
  loadCollectionStage,
  stageAssignable,
} from "../src/lib/studios/collection-stage";
import { parseCollectionInput } from "../src/lib/studios/input";
import type { CollectionInput } from "../src/lib/studios/studio";
import {
  createCollection,
  duplicateStudio,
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

const STUDIO = "studio-stage-01";
const HOST = 1;
const MEMBER = 2;
const WALL = "11111111-1111-4111-8111-111111111111";
const HIDDEN = "22222222-2222-4222-8222-222222222222";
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
    `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at) VALUES
       ('${WALL}', ${MEMBER}, '教室の壁', 'public', '{}', 0, 0),
       ('${HIDDEN}', ${HOST}, '準備中の舞台', 'unlisted', '{}', 0, 0)`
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

describe("ステージの指定の読み書き", () => {
  it("作成で指定し、編集で変え、省けば保ち、null で外す", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      input({ stageId: WALL }),
      NOW
    );
    expect(created?.stageId).toBe(WALL);
    const id = created?.id ?? "";
    const save = async (fields: Partial<CollectionInput>) => {
      await updateCollection(db, STUDIO, id, HOST, input(fields), NOW);
      return getCollectionStageId(db, STUDIO, id);
    };
    expect(await save({ stageId: HIDDEN })).toBe(HIDDEN);
    expect(await save({ title: "題だけ直す" })).toBe(HIDDEN);
    expect(await save({ stageId: null })).toBeNull();
  });

  it("主催でない人は変えられない", async () => {
    const created = await createCollection(db, STUDIO, HOST, input(), NOW);
    const id = created?.id ?? "";
    expect(
      await updateCollection(
        db,
        STUDIO,
        id,
        MEMBER,
        input({ stageId: WALL }),
        NOW
      )
    ).toBe(false);
    expect(await getCollectionStageId(db, STUDIO, id)).toBeNull();
  });

  it("スタジオの複製で写す", async () => {
    await createCollection(db, STUDIO, HOST, input({ stageId: WALL }), NOW);
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    const row = sqlite
      .prepare("SELECT stage_id FROM studio_collections WHERE studio_id = ?")
      .get(copy?.studio.id ?? "");
    expect(row?.stage_id).toBe(WALL);
  });
});

describe("stageAssignable", () => {
  it("あるステージだけを指定できる。消えたステージも、保つだけなら通す", async () => {
    const gone = "33333333-3333-4333-8333-333333333333";
    expect(await stageAssignable(db, WALL, null)).toBe(true);
    expect(await stageAssignable(db, HIDDEN, null)).toBe(true);
    expect(await stageAssignable(db, null, WALL)).toBe(true);
    expect(await stageAssignable(db, gone, null)).toBe(false);
    expect(await stageAssignable(db, gone, gone)).toBe(true);
  });
});

describe("loadCollectionStage (見る人に出すもの)", () => {
  it("公開のステージは、所属していない人にも出す", async () => {
    expect(await loadCollectionStage(db, WALL, null)).toEqual({
      kind: "stage",
      id: WALL,
      name: "教室の壁",
      owner: "member",
    });
  });

  it("限定公開のステージは、所属者にだけ出す", async () => {
    expect(await loadCollectionStage(db, HIDDEN, "member")).toMatchObject({
      name: "準備中の舞台",
    });
    expect(await loadCollectionStage(db, HIDDEN, null)).toBeNull();
    // 指定した後に限定公開へ戻しても同じ。
    sqlite.exec(
      `UPDATE stages SET visibility = 'unlisted' WHERE id = '${WALL}'`
    );
    expect(await loadCollectionStage(db, WALL, null)).toBeNull();
  });

  it("消えたことは、所属者にだけ伝える", async () => {
    sqlite.exec(`DELETE FROM stages WHERE id = '${WALL}'`);
    expect(await loadCollectionStage(db, WALL, "host")).toEqual({
      kind: "gone",
      id: WALL,
    });
    expect(await loadCollectionStage(db, WALL, null)).toBeNull();
    expect(await loadCollectionStage(db, null, "host")).toBeNull();
  });
});

describe("フォームの値", () => {
  const ORIGIN = "https://p5stage.org";
  const read = (stage: unknown) =>
    parseCollectionInput({ title: "第 1 回", stage }, ORIGIN);

  it.each([
    WALL,
    ` ${ORIGIN}/stages/${WALL} `,
    `${ORIGIN}/ja/stages/${WALL}`,
    `/stages/${WALL}/edit?from=x`,
  ])("%s を読む", (value) => {
    expect(read(value).stageId).toBe(WALL);
  });

  it("空は指定なし、省略は今の指定を保つ", () => {
    expect(read("").stageId).toBeNull();
    expect(read(null).stageId).toBeNull();
    expect("stageId" in read(undefined)).toBe(false);
  });

  it.each([
    `https://example.com/stages/${WALL}`,
    `${ORIGIN}/@host/${WALL}`,
    `${ORIGIN}/stages/new`,
    `${ORIGIN}/stages/${WALL}/other`,
    "壁",
    1,
  ])("%s は断る", (value) => {
    expect(() => read(value)).toThrow("ステージの URL");
  });
});
