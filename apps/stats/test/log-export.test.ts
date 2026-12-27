/**
 * 操作の記録の研究用の書き出し (#1344 / ADR 0815 決定 3)。
 *
 * 実際のマイグレーションを当てた SQLite に、本体と同じ書き込みで模擬の訪問を入れ、
 * 書き出しのスクリプトと同じ手順でフォルダへ写す。
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { VISIT_MAX_MS } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { syncLog, type Query } from "../../../scripts/stats-log.ts";
import { eventsSql, visitsSql } from "../src/log-export";
import {
  appendEvents,
  eraseOwnLog,
  purgeExpiredLog,
  startVisit,
} from "../src/log-store";
import { asD1, sqliteWith } from "./helpers/sqlite-d1";

const ALICE = 7_000_101;
const BOB = 7_000_202;
const DAY1 = new Date("2027-02-01T03:00:00Z");
const DAY2 = new Date("2027-02-02T03:00:00Z");
const DAY3 = new Date(DAY2.getTime() + VISIT_MAX_MS);
const TAB = "00000000000000aa";
const PAGE = "00000000000000bb";

let sqlite: DatabaseSync;
let db: D1Database;
let dir: string;
let asked: string[];

const query: Query = (sql) => {
  asked.push(sql);
  return sqlite.prepare(sql).all();
};
const sync = () => syncLog(dir, "remote", query);

async function visit(userId: number, now: Date): Promise<string> {
  const id = await startVisit(db, userId, now);
  if (id === null) throw new Error("訪問を始められない");
  const events = ["open", "closed"].map((to, seq) => ({
    tab: TAB,
    page: PAGE,
    seq,
    at: seq * 100,
    kind: "code",
    values: { to },
  }));
  expect(await appendEvents(db, userId, id, events, now)).toBe(true);
  return id;
}

function files(): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort();
}

function read(day: string): { visit: string }[] {
  return readFileSync(join(dir, `${day}.jsonl`), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as { visit: string });
}

beforeEach(() => {
  sqlite = sqliteWith(
    ["0001_stats_counts.sql", "0002_research_log.sql"].map((name) =>
      readFileSync(join(import.meta.dirname, "..", "migrations", name), "utf8")
    )
  );
  db = asD1(sqlite);
  dir = mkdtempSync(join(tmpdir(), "stats-log-"));
  asked = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true });
});

describe("操作の記録の書き出し", () => {
  it("受け付けを終えた訪問だけを、日ごとのファイルに 1 行ずつ写す", async () => {
    const first = await visit(ALICE, DAY1);
    await visit(BOB, DAY2);
    await purgeExpiredLog(db, DAY2);

    expect(sync()).toEqual({ added: 1, removed: 0 });
    expect(files()).toEqual(["2027-02-01.jsonl"]);
    expect(read("2027-02-01")).toEqual([
      {
        visit: first,
        day_jst: "2027-02-01",
        events: ["open", "closed"].map((to, seq) => ({
          tab: TAB,
          page: PAGE,
          seq,
          at_ms: seq * 100,
          version: 1,
          kind: "code",
          values: { to },
        })),
      },
    ]);
  });

  it("持ち主番号と利用者の ID を、読みも出しもしない", async () => {
    await visit(ALICE, DAY1);
    await visit(ALICE, DAY1);
    await purgeExpiredLog(db, DAY2);
    sync();

    const { owner_id } = sqlite
      .prepare("SELECT owner_id FROM log_owners")
      .get() as { owner_id: string };
    const written = readFileSync(join(dir, "2027-02-01.jsonl"), "utf8");
    expect(written).not.toContain(owner_id);
    expect(written).not.toContain(String(ALICE));
    expect(written).not.toMatch(/owner|user|generation/);
    expect(asked.join("\n")).not.toMatch(/owner|user|generation|\*/);
  });

  it("2 度目は、増えた訪問の操作だけを読んで足す", async () => {
    const first = await visit(ALICE, DAY1);
    await purgeExpiredLog(db, DAY2);
    sync();
    const second = await visit(BOB, DAY2);
    await purgeExpiredLog(db, DAY3);

    asked = [];
    expect(sync()).toEqual({ added: 1, removed: 0 });
    expect(asked).toEqual([visitsSql(null), eventsSql([second])]);
    expect(read("2027-02-01").map((line) => line.visit)).toEqual([first]);
    expect(read("2027-02-02").map((line) => line.visit)).toEqual([second]);

    asked = [];
    expect(sync()).toEqual({ added: 0, removed: 0 });
    expect(asked).toEqual([visitsSql(null)]);
  });

  it("本人が消した訪問を、手元からも消す", async () => {
    await visit(ALICE, DAY1);
    const kept = await visit(BOB, DAY1);
    await visit(ALICE, DAY2);
    await purgeExpiredLog(db, DAY3);
    sync();
    await eraseOwnLog(db, ALICE);

    expect(sync()).toEqual({ added: 0, removed: 2 });
    expect(files()).toEqual(["2027-02-01.jsonl"]);
    expect(read("2027-02-01").map((line) => line.visit)).toEqual([kept]);
  });

  it("別の D1 を写したフォルダ・関係の無いフォルダには触れない", async () => {
    await visit(ALICE, DAY1);
    await purgeExpiredLog(db, DAY2);
    sync();
    expect(() => syncLog(dir, "local", () => [])).toThrow("remote");
    expect(files()).toEqual(["2027-02-01.jsonl"]);

    rmSync(join(dir, "source.txt"));
    expect(sync).toThrow("空でなく");
  });

  it("ID の形が違えば、文を組み立てない", () => {
    expect(() => eventsSql(["' OR 1=1 --"])).toThrow();
    expect(() => visitsSql("'")).toThrow();
  });
});
