/**
 * 人気順のスコアを D1 に書く Cron の仕事 (#201 / ADR 0033 の決定 5)。
 *
 * 約束は 3 つ — 一覧に出る作品にスコアを書くこと、一覧に出なくなった作品を 0 に
 * 戻すこと、値が変わらない作品は書かないこと。SQL の中の性質なので、Node 同梱の
 * SQLite (`node:sqlite`) に実際のマイグレーション (0022) を当てて本物の文を流す
 * (`views-store.test.ts` と同じ)。D1 も SQLite で、ここで使う機能
 * (`UPDATE … FROM`・`json_each`・`->>`・STRICT) は同じ。
 */

import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { trendingScore } from "../src/lib/sketches/trending";
import { refreshTrendingScores } from "../src/lib/sketches/trending-store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      const info = sqlite.prepare(sql).run(...args);
      return Promise.resolve({
        results: [],
        meta: { changes: Number(info.changes) },
      });
    },
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => ({ ...row })),
      }),
  });

  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 4, 4, 17);

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // 作品の表は、このテストが触る列だけの形で置く (足す列は 0022 が足す)。
  sqlite.exec(
    `CREATE TABLE sketches (
       id TEXT PRIMARY KEY,
       visibility TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL,
       current_revision TEXT,
       gist_deleted_at INTEGER,
       deleted_at INTEGER,
       like_count INTEGER NOT NULL DEFAULT 0,
       view_count INTEGER NOT NULL DEFAULT 0
     ) STRICT`
  );
  sqlite.exec(
    readFileSync(
      new URL("../migrations/0022_sketch_trending.sql", import.meta.url),
      "utf8"
    )
  );
});

interface Seed {
  readonly id: string;
  readonly visibility?: "public" | "unlisted";
  readonly createdAt?: number;
  readonly revision?: string | null;
  readonly frozen?: boolean;
  readonly deleted?: boolean;
  readonly likes?: number;
  readonly views?: number;
  readonly score?: number;
}

function insert(seed: Seed): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, visibility, created_at, updated_at, current_revision,
          gist_deleted_at, deleted_at, like_count, view_count, trending_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.visibility ?? "public",
      seed.createdAt ?? NOW - HOUR,
      seed.createdAt ?? NOW - HOUR,
      seed.revision === undefined ? "rev1" : seed.revision,
      seed.frozen === true ? NOW : null,
      seed.deleted === true ? NOW : null,
      seed.likes ?? 0,
      seed.views ?? 0,
      seed.score ?? 0
    );
}

function score(id: string): number {
  const row = sqlite
    .prepare("SELECT trending_score FROM sketches WHERE id = ?")
    .get(id);
  return Number(row?.trending_score);
}

/** 人気順の並び (一覧が引くのと同じ索引・同じ順)。 */
function trendingOrder(): string[] {
  return sqlite
    .prepare(
      `SELECT id FROM sketches
        WHERE visibility = 'public'
        ORDER BY trending_score DESC, id DESC`
    )
    .all()
    .map((row) => String(row.id));
}

describe("refreshTrendingScores", () => {
  it("一覧に出る作品にスコアを書き、並びが反応の多い順に変わる", async () => {
    insert({ id: "Quiet00000000000" });
    insert({ id: "Liked00000000000", likes: 3, views: 100 });
    insert({ id: "Viewed0000000000", views: 50 });

    // Cron の前は全部 0 で、同点は id の順。
    expect(trendingOrder()).toEqual([
      "Viewed0000000000",
      "Quiet00000000000",
      "Liked00000000000",
    ]);

    const report = await refreshTrendingScores(db, NOW);

    expect(report).toEqual({ scanned: 3, written: 2 });
    expect(score("Liked00000000000")).toBe(
      trendingScore({ likes: 3, views: 100, createdAt: NOW - HOUR }, NOW)
    );
    expect(score("Quiet00000000000")).toBe(0);
    expect(trendingOrder()).toEqual([
      "Liked00000000000",
      "Viewed0000000000",
      "Quiet00000000000",
    ]);
  });

  it("一覧に出ない作品は 0 に戻す", async () => {
    const stale = 0.5;
    insert({
      id: "Unlisted00000000",
      visibility: "unlisted",
      likes: 5,
      score: stale,
    });
    insert({ id: "Unsaved000000000", revision: null, likes: 5, score: stale });
    insert({ id: "Frozen0000000000", frozen: true, likes: 5, score: stale });
    insert({ id: "Deleted000000000", deleted: true, likes: 5, score: stale });

    const report = await refreshTrendingScores(db, NOW);

    expect(report).toEqual({ scanned: 4, written: 4 });
    for (const id of [
      "Unlisted00000000",
      "Unsaved000000000",
      "Frozen0000000000",
      "Deleted000000000",
    ]) {
      expect(score(id)).toBe(0);
    }
  });

  it("値が変わらなければ書かない (2 回目は 0 件)", async () => {
    insert({ id: "Liked00000000000", likes: 3 });
    insert({ id: "Quiet00000000000" });

    expect((await refreshTrendingScores(db, NOW)).written).toBe(1);
    expect(await refreshTrendingScores(db, NOW)).toEqual({
      scanned: 2,
      written: 0,
    });
  });

  it("翌日には減衰した値で書き直す", async () => {
    insert({ id: "Liked00000000000", likes: 3 });

    await refreshTrendingScores(db, NOW);
    const first = score("Liked00000000000");
    await refreshTrendingScores(db, NOW + 24 * HOUR);

    expect(score("Liked00000000000")).toBeLessThan(first);
    expect(score("Liked00000000000")).toBeGreaterThan(0);
  });

  it("作品が無くても落ちない", async () => {
    expect(await refreshTrendingScores(db, NOW)).toEqual({
      scanned: 0,
      written: 0,
    });
  });

  it("1 ページに収まらない数でも、全部読んで書く", async () => {
    const ids = Array.from(
      { length: 1200 },
      (_, index) => `S${String(index).padStart(15, "0")}`
    );
    for (const id of ids) insert({ id, likes: 1 });

    const report = await refreshTrendingScores(db, NOW);

    expect(report).toEqual({ scanned: 1200, written: 1200 });
    expect(score(ids[0] ?? "")).toBeGreaterThan(0);
    expect(score(ids[1199] ?? "")).toBeGreaterThan(0);
  });
});
