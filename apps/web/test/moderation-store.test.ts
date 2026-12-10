/**
 * 通報と運営の処分の D1 (#451 / ADR 0085)。
 *
 * 約束は 4 つ。
 *
 * - **同じ人の通報は 1 件に数える。** 何度送っても仮の外しに届かない
 * - **別々の 3 人の未処理の通報で仮に外す。** 外すのは処分が無いときだけで、運営の決定を
 *   上書きしない
 * - **運営の判断はその作品の未処理の通報を片付ける。** 片付いた後の通報は数え直す
 * - **管理画面は未処理の通報を作品ごとに束ね、多い順に並べる**
 *
 * SQL の中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを
 * すべて当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { REPORT_HOLD_THRESHOLD } from "../src/lib/moderation/report";
import {
  decideSketchModeration,
  listHiddenSketches,
  listReportedSketches,
  submitSketchReport,
} from "../src/lib/moderation/store";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

type Bound = { sql: string; args: SQLInputValue[] };

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる (`batch` はトランザクション)。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const run = ({ sql, args }: Bound) => {
    const info = sqlite.prepare(sql).run(...args);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes) },
    };
  };
  const statement = (sql: string, args: SQLInputValue[]) => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => ({ ...row })),
      }),
    run: () => Promise.resolve(run({ sql, args })),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Bound[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(run);
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

const OWNER = 1;
const REPORTERS = [2, 3, 4, 5] as const;
/** 閾値に届かせる通報者 (それより前の通報者だけでは届かない)。 */
const LAST_REPORTER = REPORTERS[REPORT_HOLD_THRESHOLD - 1] ?? 0;
const SKETCH = "Sketch0000000000";
const OTHER_SKETCH = "Other00000000000";

let sqlite: DatabaseSync;
let db: D1Database;

function hold(id: string): unknown {
  return sqlite
    .prepare(`SELECT moderation_hold FROM sketches WHERE id = ?`)
    .get(id)?.moderation_hold;
}

function openReports(id: string): number {
  return Number(
    sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM reports
          WHERE target_id = ? AND resolved_at IS NULL`
      )
      .get(id)?.n
  );
}

function report(reporter: number, id = SKETCH, now = 1) {
  return submitSketchReport(
    db,
    id,
    reporter,
    { reason: "spam", note: null },
    REPORT_HOLD_THRESHOLD,
    now
  );
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (1, 'owner', NULL, 0, 0), (2, 'r2', NULL, 0, 0),
            (3, 'r3', NULL, 0, 0), (4, 'r4', NULL, 0, 0), (5, 'r5', NULL, 0, 0)`
  );
  for (const [id, updated] of [
    [SKETCH, 1],
    [OTHER_SKETCH, 2],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            current_revision)
         VALUES (?, ?, ?, ?, 'public', 0, ?, 'rev1')`
      )
      .run(id, OWNER, `gist-${id}`, `title ${id}`, updated);
  }
});

describe("submitSketchReport", () => {
  it("同じ人の通報は 1 件で、理由と言葉を上書きする", async () => {
    await report(REPORTERS[0]);
    await submitSketchReport(
      db,
      SKETCH,
      REPORTERS[0],
      { reason: "phishing", note: "偽のログイン画面" },
      REPORT_HOLD_THRESHOLD,
      2
    );
    await report(REPORTERS[0], SKETCH, 3);

    expect(openReports(SKETCH)).toBe(1);
    expect(hold(SKETCH)).toBeNull();
    const rows = sqlite
      .prepare(`SELECT reason, note, created_at FROM reports`)
      .all();
    expect(rows).toEqual([{ reason: "spam", note: null, created_at: 3 }]);
  });

  it("別々の人の未処理の通報が閾値に達したら仮に外す", async () => {
    for (const reporter of REPORTERS.slice(0, REPORT_HOLD_THRESHOLD - 1)) {
      await report(reporter);
    }
    expect(hold(SKETCH)).toBeNull();

    await report(LAST_REPORTER);
    expect(hold(SKETCH)).toBe("pending");
    // ほかの作品は動かない。
    expect(hold(OTHER_SKETCH)).toBeNull();
  });

  it("運営の決定を仮の外しで上書きしない", async () => {
    await decideSketchModeration(db, SKETCH, "hidden", 1);
    for (const reporter of REPORTERS) await report(reporter);
    expect(hold(SKETCH)).toBe("hidden");

    // 戻した作品にも、改めて通報がたまれば仮に外す (戻したときに通報は片付いている)。
    await decideSketchModeration(db, SKETCH, null, 2);
    expect(hold(SKETCH)).toBeNull();
    expect(openReports(SKETCH)).toBe(0);
    for (const reporter of REPORTERS.slice(0, REPORT_HOLD_THRESHOLD - 1)) {
      await report(reporter, SKETCH, 3);
    }
    expect(hold(SKETCH)).toBeNull();
    await report(LAST_REPORTER, SKETCH, 3);
    expect(hold(SKETCH)).toBe("pending");
  });
});

describe("decideSketchModeration", () => {
  it("処分を書き、その作品の未処理の通報だけを片付ける", async () => {
    await report(REPORTERS[0]);
    await report(REPORTERS[0], OTHER_SKETCH);

    expect(await decideSketchModeration(db, SKETCH, "hidden", 9)).toBe(true);
    expect(hold(SKETCH)).toBe("hidden");
    expect(openReports(SKETCH)).toBe(0);
    expect(openReports(OTHER_SKETCH)).toBe(1);
  });

  it("無い作品なら false", async () => {
    expect(await decideSketchModeration(db, "Missing000000000", null, 1)).toBe(
      false
    );
  });
});

describe("listReportedSketches", () => {
  it("未処理の通報を作品ごとに束ね、通報の多い順に並べる", async () => {
    await report(REPORTERS[0], OTHER_SKETCH, 10);
    await report(REPORTERS[1], SKETCH, 1);
    await submitSketchReport(
      db,
      SKETCH,
      REPORTERS[2],
      { reason: "phishing", note: "偽のログイン画面" },
      REPORT_HOLD_THRESHOLD,
      5
    );

    const listed = await listReportedSketches(db);
    expect(listed.map((entry) => entry.sketchId)).toEqual([
      SKETCH,
      OTHER_SKETCH,
    ]);
    expect(listed[0]).toMatchObject({
      title: `title ${SKETCH}`,
      ownerLogin: "owner",
      visibility: "public",
      deleted: false,
      hold: null,
    });
    // 新しい順。
    expect(listed[0]?.reports).toEqual([
      {
        reason: "phishing",
        note: "偽のログイン画面",
        reporterLogin: "r4",
        createdAt: 5,
      },
      { reason: "spam", note: null, reporterLogin: "r3", createdAt: 1 },
    ]);
  });

  it("片付いた通報は出さない", async () => {
    await report(REPORTERS[0]);
    await decideSketchModeration(db, SKETCH, null, 2);
    expect(await listReportedSketches(db)).toEqual([]);
  });
});

describe("listHiddenSketches", () => {
  it("運営が外した作品だけを出す (仮の外しと削除した作品は出さない)", async () => {
    await decideSketchModeration(db, SKETCH, "hidden", 1);
    sqlite.exec(
      `UPDATE sketches SET moderation_hold = 'pending' WHERE id = '${OTHER_SKETCH}'`
    );
    expect(await listHiddenSketches(db)).toEqual([
      { sketchId: SKETCH, title: `title ${SKETCH}`, ownerLogin: "owner" },
    ]);

    sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = '${SKETCH}'`);
    expect(await listHiddenSketches(db)).toEqual([]);
  });
});
