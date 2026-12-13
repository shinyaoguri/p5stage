/**
 * 累計の持ち方と D1 への書き出し (#824 / ADR 0126 決定 6)。
 *
 * 約束は、同じ累計を何度書いても二重に数えないこと、古い (小さい) 累計で新しい値を巻き戻さない
 * こと、月・版・区分ごとに分かれること。どれも SQL の中の性質なので、Node 同梱の SQLite に
 * 実際のマイグレーションを当てて、本物の文を流して確かめる (D1 も DO の保存も SQLite)。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  TALLY_INCREMENT,
  TALLY_SCHEMA,
  TALLY_SELECT,
  flushTally,
  incrementArgs,
  purgeExpired,
  type TallyRow,
} from "../src/tally-store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      sqlite.prepare(sql).run(...args);
      return Promise.resolve({ results: [] });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const NOW = new Date("2027-01-01T00:00:00Z");
const LATER = new Date("2027-01-01T00:10:00Z");

let d1Sqlite: DatabaseSync;
let db: D1Database;

function counts(): Record<string, unknown>[] {
  return d1Sqlite
    .prepare(
      "SELECT month_jst, metric_version, metric, dimension, bucket, count, updated_at FROM stats_counts ORDER BY month_jst, metric, dimension, bucket"
    )
    .all()
    .map((row) => ({ ...row }));
}

function row(count: number, bucket = "all", dimension = "total"): TallyRow {
  return { metric_version: 1, metric: "view", dimension, bucket, count };
}

beforeEach(() => {
  d1Sqlite = new DatabaseSync(":memory:");
  d1Sqlite.exec(
    readFileSync(
      join(import.meta.dirname, "..", "migrations", "0001_stats_counts.sql"),
      "utf8"
    )
  );
  db = asD1(d1Sqlite);
});

describe("DO の累計", () => {
  it("区分ごとに +1 ずつ数える", () => {
    const tally = new DatabaseSync(":memory:");
    tally.exec(TALLY_SCHEMA);
    const total = {
      version: 1,
      metric: "view",
      dimension: "total",
      bucket: "all",
    } as const;
    const jp = {
      version: 1,
      metric: "view",
      dimension: "country",
      bucket: "JP",
    } as const;
    const nextVersion = { ...total, version: 2 } as const;
    for (const bucket of [total, jp, total, nextVersion]) {
      tally.prepare(TALLY_INCREMENT).run(...incrementArgs(bucket));
    }
    const rows = tally
      .prepare(TALLY_SELECT)
      .all()
      .map((r) => ({ ...r }));
    expect(rows).toEqual(
      expect.arrayContaining([
        { ...row(2) },
        { ...row(1, "JP", "country") },
        { ...row(1), metric_version: 2 },
      ])
    );
    expect(rows).toHaveLength(3);
  });
});

describe("flushTally", () => {
  it("累計を月・版・区分ごとに書く", async () => {
    await flushTally(db, "2027-01", [row(3), row(2, "JP", "country")], NOW);
    expect(counts()).toEqual([
      {
        month_jst: "2027-01",
        metric_version: 1,
        metric: "view",
        dimension: "country",
        bucket: "JP",
        count: 2,
        updated_at: NOW.toISOString(),
      },
      {
        month_jst: "2027-01",
        metric_version: 1,
        metric: "view",
        dimension: "total",
        bucket: "all",
        count: 3,
        updated_at: NOW.toISOString(),
      },
    ]);
  });

  it("同じ累計を書き直しても二重に数えない", async () => {
    await flushTally(db, "2027-01", [row(3)], NOW);
    await flushTally(db, "2027-01", [row(3)], LATER);
    expect(counts().map((r) => [r.count, r.updated_at])).toEqual([
      [3, NOW.toISOString()],
    ]);
  });

  it("増えた累計で上書きし、古い (小さい) 累計では巻き戻さない", async () => {
    await flushTally(db, "2027-01", [row(3)], NOW);
    await flushTally(db, "2027-01", [row(5)], LATER);
    await flushTally(db, "2027-01", [row(4)], new Date("2027-01-01T00:20:00Z"));
    expect(counts().map((r) => [r.count, r.updated_at])).toEqual([
      [5, LATER.toISOString()],
    ]);
  });

  it("月が違えば別の行になる", async () => {
    await flushTally(db, "2026-12", [row(7)], NOW);
    await flushTally(db, "2027-01", [row(1)], NOW);
    expect(counts().map((r) => [r.month_jst, r.count])).toEqual([
      ["2026-12", 7],
      ["2027-01", 1],
    ]);
  });

  it("累計が空なら何も書かない", async () => {
    await flushTally(db, "2027-01", [], NOW);
    expect(counts()).toEqual([]);
  });
});

describe("purgeExpired (#829)", () => {
  it("確定から 24 か月を過ぎた月の行だけを消す", async () => {
    for (const month of ["2026-12", "2027-01", "2027-02"]) {
      await flushTally(db, month, [row(3)], NOW);
    }
    // 2029-02 (JST) の時点: 2027-01 は 2027-02-01 に明けてから 24 か月を過ぎた。2027-02 はまだ。
    await purgeExpired(db, new Date("2029-02-01T00:00:00+09:00"));
    expect(counts().map((r) => r.month_jst)).toEqual(["2027-02"]);
  });

  it("月の境は JST で数える", async () => {
    await flushTally(db, "2027-01", [row(3)], NOW);
    // UTC ではまだ 1 月 31 日だが、JST では 2029-02-01 になっている。
    await purgeExpired(db, new Date("2029-01-31T15:00:00Z"));
    expect(counts()).toEqual([]);
  });

  it("期限の前の月は残す", async () => {
    await flushTally(db, "2027-01", [row(3)], NOW);
    await purgeExpired(db, new Date("2029-01-31T14:59:59Z"));
    expect(counts().map((r) => r.month_jst)).toEqual(["2027-01"]);
  });
});
