/**
 * ログイン中の人の操作の記録 (#1340 / ADR 0815 決定 3〜6)。
 *
 * 約束は SQL の条件の中にあるので、実際のマイグレーションを当てた SQLite に本物の文を流す。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { VISIT_MAX_MS } from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import { asD1, sqliteWith } from "./helpers/sqlite-d1";
import {
  MAX_EVENTS_PER_VISIT,
  appendEvents,
  eraseOwnLog,
  isRecording,
  logRetentionCutoff,
  purgeExpiredLog,
  readOwnLog,
  setRecording,
  startVisit,
  type OwnLogCursor,
} from "../src/log-store";

const ALICE = 101;
const BOB = 202;
const NOW = new Date("2027-02-01T03:00:00Z");
const TAB = "00000000000000aa";
const PAGE = "00000000000000bb";

let sqlite: DatabaseSync;
let db: D1Database;

function code(seq: number, page = PAGE) {
  return {
    tab: TAB,
    page,
    seq,
    at: seq * 100,
    kind: "code",
    values: { to: "open" },
  };
}

function count(table: string): number {
  return Number(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
}

async function visitOf(userId: number, now = NOW): Promise<string> {
  const id = await startVisit(db, userId, now);
  if (id === null) throw new Error("訪問を始められない");
  return id;
}

beforeEach(() => {
  sqlite = sqliteWith(
    ["0001_stats_counts.sql", "0002_research_log.sql"].map((name) =>
      readFileSync(join(import.meta.dirname, "..", "migrations", name), "utf8")
    )
  );
  db = asD1(sqlite);
});

describe("記録する", () => {
  it("既定で記録し、訪問の日は JST で残す", async () => {
    expect(await isRecording(db, ALICE)).toBe(true);
    const visit = await visitOf(ALICE, new Date("2027-01-31T15:00:00Z"));
    expect(await appendEvents(db, ALICE, visit, [code(0)], NOW)).toBe(true);
    const { rows, next } = await readOwnLog(db, ALICE, null);
    expect(next).toBeNull();
    expect(rows.map((row) => ({ ...row }))).toEqual([
      {
        visit_id: visit,
        day_jst: "2027-02-01",
        tab_id: TAB,
        page_id: PAGE,
        seq: 0,
        log_version: 1,
        at_ms: 0,
        kind: "code",
        detail: '{"to":"open"}',
      },
    ]);
  });

  it("送り直しを 2 件に数えない", async () => {
    const visit = await visitOf(ALICE);
    await appendEvents(db, ALICE, visit, [code(0), code(1)], NOW);
    await appendEvents(db, ALICE, visit, [code(1), code(2)], NOW);
    expect(count("log_events")).toBe(3);
  });

  it("ほかの人の訪問・知らない訪問・期限を過ぎた訪問には入れない", async () => {
    const visit = await visitOf(ALICE);
    await visitOf(BOB);
    expect(await appendEvents(db, BOB, visit, [code(0)], NOW)).toBe(false);
    expect(await appendEvents(db, ALICE, PAGE, [code(0)], NOW)).toBe(false);
    const last = new Date(NOW.getTime() + VISIT_MAX_MS - 1);
    expect(await appendEvents(db, ALICE, visit, [code(0)], last)).toBe(true);
    const over = new Date(NOW.getTime() + VISIT_MAX_MS);
    expect(await appendEvents(db, ALICE, visit, [code(1)], over)).toBe(false);
    expect(count("log_events")).toBe(1);
  });

  it("形の違う操作が 1 件でもあれば、全体を入れない", async () => {
    const visit = await visitOf(ALICE);
    const bad = { ...code(1), values: { to: "https://example.com/" } };
    expect(await appendEvents(db, ALICE, visit, [code(0), bad], NOW)).toBe(
      false
    );
    expect(count("log_events")).toBe(0);
  });

  it("1 つの訪問に残せる数を超える分は入れない", async () => {
    const visit = await visitOf(ALICE);
    for (let sent = 0; sent < MAX_EVENTS_PER_VISIT + 200; sent += 100) {
      const page = Math.floor(sent / 1000)
        .toString(16)
        .padStart(16, "0");
      const events = Array.from({ length: 100 }, (_, i) =>
        code((sent % 1000) + i, page)
      );
      await appendEvents(db, ALICE, visit, events, NOW);
    }
    expect(count("log_events")).toBe(MAX_EVENTS_PER_VISIT);
  });
});

describe("止める", () => {
  it("止めると訪問を始められず、続いていた訪問に遅れて届いた分も入らない", async () => {
    const visit = await visitOf(ALICE);
    await setRecording(db, ALICE, false);
    expect(await isRecording(db, ALICE)).toBe(false);
    expect(await startVisit(db, ALICE, NOW)).toBeNull();
    expect(await appendEvents(db, ALICE, visit, [code(0)], NOW)).toBe(false);
    // 再開しても、止める前の訪問は開かない。
    await setRecording(db, ALICE, true);
    expect(await appendEvents(db, ALICE, visit, [code(0)], NOW)).toBe(false);
    expect(count("log_events")).toBe(0);
    expect(
      await appendEvents(db, ALICE, await visitOf(ALICE), [code(0)], NOW)
    ).toBe(true);
  });

  it("まだ記録の無い人も止められる。同じ設定をもう一度選んでも訪問は閉じない", async () => {
    await setRecording(db, BOB, false);
    expect(await startVisit(db, BOB, NOW)).toBeNull();
    const visit = await visitOf(ALICE);
    await setRecording(db, ALICE, true);
    expect(await appendEvents(db, ALICE, visit, [code(0)], NOW)).toBe(true);
  });
});

describe("全部消す", () => {
  it("本人の分だけを消し、遅れて届いた分を復活させず、設定は変えない", async () => {
    const visit = await visitOf(ALICE);
    const other = await visitOf(BOB);
    await appendEvents(db, ALICE, visit, [code(0)], NOW);
    await appendEvents(db, BOB, other, [code(0)], NOW);
    await eraseOwnLog(db, ALICE);
    expect(await appendEvents(db, ALICE, visit, [code(1)], NOW)).toBe(false);
    expect((await readOwnLog(db, ALICE, null)).rows).toEqual([]);
    expect((await readOwnLog(db, BOB, null)).rows).toHaveLength(1);
    expect(await isRecording(db, ALICE)).toBe(true);

    await setRecording(db, ALICE, false);
    await eraseOwnLog(db, ALICE);
    expect(await isRecording(db, ALICE)).toBe(false);
  });
});

describe("取り出す", () => {
  it("頁に分けても漏れと重なりが無く、操作の無い訪問も含む", async () => {
    const visits = await Promise.all([1, 2, 3].map(() => visitOf(ALICE)));
    await appendEvents(
      db,
      ALICE,
      visits[0] ?? "",
      [code(0), code(1), code(0, TAB)],
      NOW
    );
    await appendEvents(db, ALICE, visits[1] ?? "", [code(0)], NOW);
    await appendEvents(db, BOB, await visitOf(BOB), [code(0)], NOW);

    const seen: string[] = [];
    let cursor: OwnLogCursor | null = null;
    do {
      const page = await readOwnLog(db, ALICE, cursor, 2);
      seen.push(...page.rows.map((r) => `${r.visit_id}/${r.page_id}/${r.seq}`));
      cursor = page.next;
    } while (cursor !== null);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toContain(`${visits[2]}/null/null`);
  });
});

describe("保持", () => {
  it("始まってから 5 年を過ぎた訪問だけを消す。月次の件数は残す", async () => {
    const old = await visitOf(ALICE, new Date("2027-01-31T14:59:59Z"));
    await appendEvents(db, ALICE, old, [code(0)], NOW);
    const kept = await visitOf(ALICE, new Date("2027-01-31T15:00:00Z"));
    sqlite.exec(
      `INSERT INTO stats_counts VALUES ('2020-01', 1, 'view', 'total', 'all', 12, '2020-02-01')`
    );
    const now = new Date("2032-02-01T00:00:00+09:00");
    expect(logRetentionCutoff(now)).toBe("2027-02-01");
    await purgeExpiredLog(db, now);
    const { rows } = await readOwnLog(db, ALICE, null);
    expect(rows.map((row) => row.visit_id)).toEqual([kept]);
    expect(count("log_events")).toBe(0);
    expect(count("stats_counts")).toBe(1);
  });

  it("受け付けを終えた訪問から、正確な時刻を消す", async () => {
    await visitOf(ALICE, new Date(NOW.getTime() - VISIT_MAX_MS));
    const open = await visitOf(ALICE);
    await purgeExpiredLog(db, NOW);
    const left = sqlite
      .prepare(`SELECT visit_id FROM log_visits WHERE open_until IS NOT NULL`)
      .all();
    expect(left.map((row) => row.visit_id)).toEqual([open]);
  });
});
