/**
 * 閲覧数を D1 へ集計する書き込み (#201 / ADR 0033 の決定 4・6)。
 *
 * 約束は 3 つ — **同じ日を何度集計しても数が二重にならない**こと、消えた作品・知らない
 * 作品 ID の分で集計全体を落とさないこと、数は作者にしか読めないこと。どれも SQL の
 * 中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーション
 * (0020) を当てて、本物の文を流して確かめる。D1 も SQLite で、ここで使う機能
 * (`ON CONFLICT`・`json_each`・`->>`・STRICT) は同じ。
 */

import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  foldDailyViews,
  getViewCountForOwner,
} from "../src/lib/sketches/views-store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      const info = sqlite.prepare(sql).run(...args);
      return { results: [], meta: { changes: Number(info.changes) } };
    },
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });

  return {
    prepare: (sql: string) => statement(sql, []),
    // D1 の batch は 1 つのトランザクション。途中で落ちたら全部戻る。
    batch: (statements: { run(): unknown }[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((entry) => entry.run());
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        return Promise.reject(error as Error);
      }
    },
  } as unknown as D1Database;
}

const OWNER = 1;
const OTHER = 2;
const A = "AAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBB";
const GONE = "GGGGGGGGGGGGGGGG";
const UNKNOWN = "UUUUUUUUUUUUUUUU";

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // D1 は外部キーを既定で確かめる。
  sqlite.exec("PRAGMA foreign_keys = ON");
  // 作品の表は、このテストが触る列だけの形で置く。
  sqlite.exec(
    `CREATE TABLE sketches (
       id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, deleted_at INTEGER
     ) STRICT`
  );
  sqlite.exec(
    readFileSync(
      new URL("../migrations/0020_sketch_views.sql", import.meta.url),
      "utf8"
    )
  );
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, deleted_at) VALUES
       ('${A}', ${OWNER}, NULL), ('${B}', ${OWNER}, NULL), ('${GONE}', ${OWNER}, 123)`
  );
});

/** 作品の合計 (`sketches.view_count`)。 */
function total(sketchId: string): number {
  const row = sqlite
    .prepare("SELECT view_count FROM sketches WHERE id = ?")
    .get(sketchId);
  return Number(row?.view_count);
}

/** 日ごとの行。 */
function dailyRows(): unknown[] {
  return sqlite
    .prepare(
      "SELECT sketch_id, day, views FROM sketch_daily_views ORDER BY sketch_id, day"
    )
    .all()
    .map((row) => ({ ...row }));
}

describe("foldDailyViews", () => {
  it("その日の行を書き、合計を数え直す", async () => {
    const written = await foldDailyViews(db, "2026-12-03", [
      { id: A, views: 3 },
      { id: B, views: 1 },
    ]);

    expect(written).toBe(2);
    expect(dailyRows()).toEqual([
      { sketch_id: A, day: "2026-12-03", views: 3 },
      { sketch_id: B, day: "2026-12-03", views: 1 },
    ]);
    expect(total(A)).toBe(3);
    expect(total(B)).toBe(1);
  });

  it("同じ日を 2 回集計しても、数は二重にならない", async () => {
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 3 }]);
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 3 }]);

    expect(dailyRows()).toEqual([
      { sketch_id: A, day: "2026-12-03", views: 3 },
    ]);
    expect(total(A)).toBe(3);
  });

  it("集計し直して数が変わったら、足さずに置き換える", async () => {
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 3 }]);
    // 遅れて現れた点を取り込んだ。
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 5 }]);

    expect(total(A)).toBe(5);
  });

  it("別の日の分は合計に足される", async () => {
    await foldDailyViews(db, "2026-12-02", [{ id: A, views: 2 }]);
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 3 }]);

    expect(total(A)).toBe(5);
    expect(dailyRows()).toHaveLength(2);
  });

  it("知らない作品 ID の分は書かず、ほかの作品の分は書く", async () => {
    const written = await foldDailyViews(db, "2026-12-03", [
      { id: UNKNOWN, views: 9 },
      { id: A, views: 3 },
    ]);

    expect(written).toBe(1);
    expect(dailyRows()).toEqual([
      { sketch_id: A, day: "2026-12-03", views: 3 },
    ]);
  });

  it("削除された作品 (tombstone) には書かない", async () => {
    await foldDailyViews(db, "2026-12-03", [{ id: GONE, views: 4 }]);

    expect(dailyRows()).toEqual([]);
    expect(total(GONE)).toBe(0);
  });

  it("閲覧の無い日は何も書かない", async () => {
    expect(await foldDailyViews(db, "2026-12-03", [])).toBe(0);
    expect(dailyRows()).toEqual([]);
  });

  it("1 回の batch に収まらない数でも、全部集計する", async () => {
    const ids = Array.from(
      { length: 1200 },
      (_, index) => `S${String(index).padStart(15, "0")}`
    );
    for (const id of ids) {
      sqlite
        .prepare("INSERT INTO sketches (id, owner_id) VALUES (?, ?)")
        .run(id, OWNER);
    }

    const written = await foldDailyViews(
      db,
      "2026-12-03",
      ids.map((id) => ({ id, views: 1 }))
    );

    expect(written).toBe(1200);
    expect(total(ids[0] ?? "")).toBe(1);
    expect(total(ids[1199] ?? "")).toBe(1);
  });
});

describe("getViewCountForOwner", () => {
  beforeEach(async () => {
    await foldDailyViews(db, "2026-12-03", [{ id: A, views: 7 }]);
  });

  it("作者には数を返す (まだ閲覧が無ければ 0)", async () => {
    expect(await getViewCountForOwner(db, A, OWNER)).toBe(7);
    expect(await getViewCountForOwner(db, B, OWNER)).toBe(0);
  });

  it("作者でない人には返さない", async () => {
    expect(await getViewCountForOwner(db, A, OTHER)).toBeNull();
  });

  it("無い作品・削除された作品には返さない", async () => {
    expect(await getViewCountForOwner(db, UNKNOWN, OWNER)).toBeNull();
    expect(await getViewCountForOwner(db, GONE, OWNER)).toBeNull();
  });
});
