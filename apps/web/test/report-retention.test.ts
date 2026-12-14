/**
 * 片付けた通報の回収 (#899 / ADR 0138)。
 *
 * 約束は 4 つ。
 *
 * - **片付けてから 90 日たった通報は行ごと消す。** 90 日に満たないもの・未処理のものは残す
 * - **対象が処分中の間は、期限を過ぎても残す** (異議に答えるため)。戻すか、対象が消えたら消す
 * - **作品・スタジオ・感想を種類で分けて見る** (ID が同じ文字列でも、別の種類の処分に引きずられない)
 * - **1 起動の上限で止まり、続きは次の起動が消す**
 *
 * SQL の中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを
 * すべて当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { REPORT_HOLD_THRESHOLD } from "../src/lib/moderation/report";
import {
  REPORT_PURGE_BATCH,
  REPORT_PURGE_MAX_ROUNDS,
  REPORT_RETENTION_MS,
  purgeResolvedReports,
} from "../src/lib/moderation/retention";
import { submitSketchReport } from "../src/lib/moderation/store";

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
const REPORTER = 2;
const SKETCH = "Sketch0000000000";
const STUDIO = "Studio0000000000";
const COLLECTION = "Collection000000";
const FEEDBACK = "Feedback00000000";
/** 片付けた時刻。回収はこれに `REPORT_RETENTION_MS` を足した時刻から消せる。 */
const RESOLVED = 1_000_000;
const DUE = RESOLVED + REPORT_RETENTION_MS;

let sqlite: DatabaseSync;
let db: D1Database;

/** 通報を 1 件書く。`resolvedAt` が null なら未処理。 */
function insertReport(
  target: "sketch" | "studio" | "feedback",
  targetId: string,
  resolvedAt: number | null,
  reporter = REPORTER
): void {
  sqlite
    .prepare(
      `INSERT INTO reports
         (target_type, target_id, reporter_id, reason, note, created_at, resolved_at)
       VALUES (?, ?, ?, 'spam', '添えた言葉', 0, ?)`
    )
    .run(target, targetId, reporter, resolvedAt);
}

function remaining(): { target_type: string; target_id: string }[] {
  return sqlite
    .prepare(
      `SELECT target_type, target_id FROM reports ORDER BY target_type, target_id`
    )
    .all()
    .map((row) => ({
      target_type: String(row.target_type),
      target_id: String(row.target_id),
    }));
}

function setHold(table: string, id: string, hold: string | null): void {
  sqlite
    .prepare(`UPDATE ${table} SET moderation_hold = ? WHERE id = ?`)
    .run(hold, id);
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
            (3, 'r3', NULL, 0, 0), (4, 'r4', NULL, 0, 0)`
  );
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision)
       VALUES (?, ?, 'gist', 'title', 'public', 0, 0, 'rev1')`
    )
    .run(SKETCH, OWNER);
  // スタジオは 2 つ。2 つ目は作品と同じ ID の文字列 (種類で分かれることを見る)。
  for (const [id, token] of [
    [STUDIO, "token-a"],
    [SKETCH, "token-b"],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO studios
           (id, owner_id, title, description, invite_token, created_at, updated_at,
            visibility)
         VALUES (?, ?, 'studio', '', ?, 0, 0, 'unlisted')`
      )
      .run(id, OWNER, token);
  }
  sqlite
    .prepare(
      `INSERT INTO studio_collections
         (id, studio_id, title, description, position, draft, created_at, updated_at)
       VALUES (?, ?, '第 1 回', '', 0, 0, 0, 0)`
    )
    .run(COLLECTION, STUDIO);
  sqlite
    .prepare(
      `INSERT INTO studio_feedback
         (id, studio_id, collection_id, sketch_id, author_id, body, revision, created_at)
       VALUES (?, ?, ?, ?, ?, '感想', 'rev1', 0)`
    )
    .run(FEEDBACK, STUDIO, COLLECTION, SKETCH, OWNER);
});

describe("purgeResolvedReports", () => {
  it("片付けてから 90 日ちょうどで消し、1 ms 足りなければ残す", async () => {
    insertReport("sketch", SKETCH, RESOLVED);

    await purgeResolvedReports(db, DUE - 1);
    expect(remaining()).toHaveLength(1);

    const result = await purgeResolvedReports(db, DUE);
    expect(result.deleted).toBe(1);
    expect(remaining()).toEqual([]);
  });

  it("未処理の通報は、どれほど古くても残す", async () => {
    insertReport("sketch", SKETCH, null);

    await purgeResolvedReports(db, DUE * 10);
    expect(remaining()).toEqual([{ target_type: "sketch", target_id: SKETCH }]);
  });

  it("外したままの作品・制限中のスタジオ・非表示の感想の通報は、期限を過ぎても残す", async () => {
    setHold("sketches", SKETCH, "hidden");
    setHold("studios", STUDIO, "hidden");
    setHold("studio_feedback", FEEDBACK, "hidden");
    insertReport("sketch", SKETCH, RESOLVED);
    insertReport("studio", STUDIO, RESOLVED);
    insertReport("feedback", FEEDBACK, RESOLVED);

    const result = await purgeResolvedReports(db, DUE);
    expect(result.deleted).toBe(0);
    expect(remaining()).toHaveLength(3);
  });

  it("処分を戻したら、次の実行で期限を過ぎた分を消す", async () => {
    setHold("sketches", SKETCH, "hidden");
    insertReport("sketch", SKETCH, RESOLVED);
    await purgeResolvedReports(db, DUE);
    expect(remaining()).toHaveLength(1);

    setHold("sketches", SKETCH, null);
    await purgeResolvedReports(db, DUE + 1);
    expect(remaining()).toEqual([]);
  });

  it("消した作品・スタジオ、行ごと消した感想、消したスタジオの感想の通報は、処分中でも消す", async () => {
    setHold("sketches", SKETCH, "hidden");
    setHold("studios", STUDIO, "hidden");
    setHold("studio_feedback", FEEDBACK, "hidden");
    sqlite.exec(
      `UPDATE sketches SET deleted_at = 1 WHERE id = '${SKETCH}';
       UPDATE studios SET deleted_at = 1 WHERE id = '${STUDIO}';`
    );
    insertReport("sketch", SKETCH, RESOLVED);
    insertReport("studio", STUDIO, RESOLVED);
    // 消したスタジオに付いた感想 (行は残っている)。
    insertReport("feedback", FEEDBACK, RESOLVED);
    // 行ごと消した感想。
    insertReport("feedback", "GoneFeedback0000", RESOLVED);

    const result = await purgeResolvedReports(db, DUE);
    expect(result.deleted).toBe(4);
    expect(remaining()).toEqual([]);
  });

  it("作品とスタジオの ID が同じ文字列でも、別の種類の処分では残さない", async () => {
    // SKETCH と同じ ID のスタジオだけを制限する。作品は処分していない。
    setHold("studios", SKETCH, "hidden");
    insertReport("sketch", SKETCH, RESOLVED);
    insertReport("studio", SKETCH, RESOLVED);

    await purgeResolvedReports(db, DUE);
    expect(remaining()).toEqual([{ target_type: "studio", target_id: SKETCH }]);
  });

  it("処分中の作品・感想と同じ ID の文字列でも、別の種類の通報は消す", async () => {
    setHold("sketches", SKETCH, "hidden");
    insertReport("sketch", SKETCH, RESOLVED);
    insertReport("studio", SKETCH, RESOLVED);
    insertReport("feedback", SKETCH, RESOLVED);
    // 非表示の感想と同じ ID の文字列の作品 (無い作品) の通報も、感想の処分では残さない。
    setHold("studio_feedback", FEEDBACK, "hidden");
    insertReport("sketch", FEEDBACK, RESOLVED);

    await purgeResolvedReports(db, DUE);
    expect(remaining()).toEqual([{ target_type: "sketch", target_id: SKETCH }]);
  });

  it("1 起動の上限で止まり、続きは次の起動が消す", async () => {
    const limit = REPORT_PURGE_BATCH * REPORT_PURGE_MAX_ROUNDS;
    const insert = sqlite.prepare(
      `INSERT INTO reports
         (target_type, target_id, reporter_id, reason, note, created_at, resolved_at)
       VALUES ('sketch', ?, ?, 'spam', NULL, 0, ?)`
    );
    sqlite.exec("BEGIN");
    for (let i = 0; i <= limit; i += 1) {
      insert.run(`gone-${i}`, REPORTER, RESOLVED);
    }
    sqlite.exec("COMMIT");

    const first = await purgeResolvedReports(db, DUE);
    expect(first).toEqual({ deleted: limit, rounds: REPORT_PURGE_MAX_ROUNDS });
    expect(remaining()).toHaveLength(1);

    const second = await purgeResolvedReports(db, DUE);
    expect(second).toEqual({ deleted: 1, rounds: 1 });
    expect(remaining()).toEqual([]);
  });

  it("消すものが無ければ 1 回で返る", async () => {
    expect(await purgeResolvedReports(db, DUE)).toEqual({
      deleted: 0,
      rounds: 1,
    });
  });

  it("消した後に同じ人が通報し直すと、未処理として数える", async () => {
    insertReport("sketch", SKETCH, RESOLVED);
    await purgeResolvedReports(db, DUE);

    await submitSketchReport(
      db,
      SKETCH,
      REPORTER,
      { reason: "spam", note: null },
      REPORT_HOLD_THRESHOLD,
      DUE + 1
    );
    const open = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM reports
          WHERE target_id = ? AND resolved_at IS NULL`
      )
      .get(SKETCH);
    expect(Number(open?.n)).toBe(1);
  });
});
