/**
 * 閲覧数の日次の集計を、Cron の 1 回分まるごと回す (#201 / #955)。
 *
 * 見るのは「どの日まで進んだか」。Analytics Engine は、範囲に点が無い日に空の結果ではなく
 * 422 を返す。それを失敗として止まると、閲覧の無い日が 1 日あるだけで後の日が数えられない。
 * 逆に、本物の失敗を「閲覧の無い日」と読むと、その日の数が永久に抜ける。
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、SQL API は `fetch` の差し替え。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runViewFold } from "../src/lib/sketches/view-fold";
import {
  dayRange,
  MAX_QUERIES_PER_RUN,
  QUERY_PAGE_SIZE,
} from "../src/lib/sketches/view-fold-plan";

const { env } = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("cloudflare:workers", () => ({ env }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const SKETCH = "AAAAAAAAAAAAAAAA";
/** Cron が起きる時刻 (04:17 UTC = 13:17 JST) の、JST 2026-12-17。 */
const NOW = Date.parse("2026-12-17T04:17:00Z");
const WEEK = [
  "2026-12-10",
  "2026-12-11",
  "2026-12-12",
  "2026-12-13",
  "2026-12-14",
  "2026-12-15",
  "2026-12-16",
];
const UNKNOWN_TYPE =
  'Input was invalid: unable to find type of column: "index1"';

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

let sqlite: DatabaseSync;
/** SQL API へ送った SQL。 */
let sent: string[];

function asD1(): D1Database {
  const run = ({ sql, args }: Statement) => ({
    success: true,
    results: [],
    meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) },
  });
  const statement = (sql: string, args: SQLInputValue[]) => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => Promise.resolve(run({ sql, args })),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Statement[]) => Promise.resolve(statements.map(run)),
  } as unknown as D1Database;
}

const isCount = (sql: string) => sql.startsWith("SELECT COUNT() AS points");
const rowsResponse = (data: unknown[]) => Response.json({ data });

/** その日について聞いた SQL か。 */
function asks(sql: string, day: string): boolean {
  return sql.includes(`>= toDateTime(${dayRange(day)?.from})`);
}

/** SQL API の答え方を決める。 */
function answer(reply: (sql: string) => Response): void {
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const sql = String(init.body);
    sent.push(sql);
    return Promise.resolve(reply(sql));
  });
}

/** 本物と同じく、点のある日だけ行を返し、無い日は 422 を返す。 */
function analyticsWith(days: Readonly<Record<string, number>>) {
  return (sql: string): Response => {
    const day = Object.keys(days).find((key) => asks(sql, key));
    const views = day === undefined ? 0 : (days[day] ?? 0);
    if (isCount(sql)) return rowsResponse([{ points: String(views) }]);
    if (views === 0) return new Response(UNKNOWN_TYPE, { status: 422 });
    const count = String(views);
    return rowsResponse([
      { sketch_id: SKETCH, events: count, points: count, visitors: count },
    ]);
  };
}

function foldedDay(): string | null {
  const row = sqlite
    .prepare("SELECT value FROM gc_state WHERE key = 'sketch_views_folded_day'")
    .get() as { value: string } | undefined;
  return row?.value ?? null;
}

function viewCount(): number {
  return (
    sqlite
      .prepare("SELECT view_count FROM sketches WHERE id = ?")
      .get(SKETCH) as { view_count: number }
  ).view_count;
}

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sent = [];
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (7, 'author', NULL, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
     VALUES ('${SKETCH}', 7, 'gist', 'sketch', 'public', 0, 0)`
  );
  Object.assign(env, {
    DB: asD1(),
    ANALYTICS_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    ANALYTICS_API_TOKEN: "token",
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("runViewFold", () => {
  it("閲覧の無い日を 0 件として越え、後の日の閲覧を数える", async () => {
    answer(analyticsWith({ "2026-12-13": 3 }));
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ days: WEEK, rows: 1, failedDay: null });
    expect(viewCount()).toBe(3);
    expect(foldedDay()).toBe("2026-12-16");
    // 点のある日は 1 回、無い日は数え直しを入れて 2 回。失敗としては残さない。
    expect(report.queries).toBe(13);
    expect(sent).toHaveLength(13);
    expect(errors).not.toHaveBeenCalled();
  });

  it("閲覧が 1 件も無くても進み、問い合わせは上限に収まる", async () => {
    answer(analyticsWith({}));
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ days: WEEK, rows: 0, failedDay: null });
    expect(report.queries).toBeLessThanOrEqual(MAX_QUERIES_PER_RUN);
  });

  it("同じ 422 でも点があるなら、その日で止まる (数を落とさない)", async () => {
    answer((sql) =>
      isCount(sql)
        ? rowsResponse([{ points: "2" }])
        : new Response(UNKNOWN_TYPE, { status: 422 })
    );
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ days: [], failedDay: "2026-12-10" });
    expect(foldedDay()).toBeNull();
    expect(errors).toHaveBeenCalled();
  });

  it.each([
    ["断られた", () => new Response(UNKNOWN_TYPE, { status: 422 })],
    ["読めない", () => Response.json({ data: [{ points: "?" }] })],
  ])("点の数を確かめる問い合わせが%sら、その日で止まる", async (_, reply) => {
    answer((sql) =>
      isCount(sql) ? reply() : new Response(UNKNOWN_TYPE, { status: 422 })
    );
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ days: [], failedDay: "2026-12-10" });
    expect(foldedDay()).toBeNull();
  });

  it.each([
    [422, "Input was invalid: syntax error"],
    [403, "Authentication error"],
    [500, UNKNOWN_TYPE],
  ])("ほかの失敗 (%i) は数え直さずに止まる", async (status, body) => {
    answer(() => new Response(body, { status }));
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ failedDay: "2026-12-10", queries: 1 });
  });

  it("2 ページ目で同じ 422 が返っても、閲覧の無い日とは読まない", async () => {
    const full = Array.from({ length: QUERY_PAGE_SIZE }, () => ({
      sketch_id: SKETCH,
      events: "1",
      points: "1",
      visitors: "1",
    }));
    answer((sql) =>
      sql.includes("OFFSET")
        ? new Response(UNKNOWN_TYPE, { status: 422 })
        : rowsResponse(full)
    );
    const report = await runViewFold(NOW);

    expect(report).toMatchObject({ failedDay: "2026-12-10", queries: 2 });
    expect(viewCount()).toBe(0);
  });
});
