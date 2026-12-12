/**
 * 通報と運営の処分の D1 (#451 / #529 / ADR 0085)。
 *
 * 約束は 5 つ。
 *
 * - **同じ人の通報は 1 件に数える。** 何度送っても仮の外しに届かない
 * - **別々の 3 人の未処理の通報で仮に外す。** 外すのは処分が無いときだけで、運営の決定を
 *   上書きしない
 * - **運営の判断はその作品の未処理の通報を片付ける。** 片付いた後の通報は数え直す
 * - **管理画面は未処理の通報を作品・スタジオごとに束ね、種類を付けて多い順に並べる**
 * - **作品とスタジオの通報は数え合わない** (ID が同じ文字列でも種類で分かれる)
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
  decideStudioModeration,
  listHiddenTargets,
  listReportedTargets,
  submitSketchReport,
  submitStudioReport,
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
const STUDIO = "Studio0000000000";

let sqlite: DatabaseSync;
let db: D1Database;

function hold(id: string, table = "sketches"): unknown {
  return sqlite
    .prepare(`SELECT moderation_hold FROM ${table} WHERE id = ?`)
    .get(id)?.moderation_hold;
}

function studioHold(id = STUDIO): unknown {
  return hold(id, "studios");
}

function openReports(id: string, target = "sketch"): number {
  return Number(
    sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM reports
          WHERE target_type = ? AND target_id = ? AND resolved_at IS NULL`
      )
      .get(target, id)?.n
  );
}

function reportStudio(reporter: number, id = STUDIO, now = 1) {
  return submitStudioReport(
    db,
    id,
    reporter,
    { reason: "phishing", note: null },
    REPORT_HOLD_THRESHOLD,
    now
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
         VALUES (?, ?, ?, '', ?, 0, 0, 'unlisted')`
      )
      .run(id, OWNER, `studio ${id}`, token);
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

describe("listReportedTargets", () => {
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

    const listed = await listReportedTargets(db);
    expect(listed.map((entry) => entry.targetId)).toEqual([
      SKETCH,
      OTHER_SKETCH,
    ]);
    expect(listed[0]).toMatchObject({
      targetType: "sketch",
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
    expect(await listReportedTargets(db)).toEqual([]);
  });
});

describe("listHiddenTargets", () => {
  it("運営が外した作品だけを出す (仮の外しと削除した作品は出さない)", async () => {
    await decideSketchModeration(db, SKETCH, "hidden", 1);
    sqlite.exec(
      `UPDATE sketches SET moderation_hold = 'pending' WHERE id = '${OTHER_SKETCH}'`
    );
    expect(await listHiddenTargets(db)).toEqual([
      {
        targetType: "sketch",
        targetId: SKETCH,
        title: `title ${SKETCH}`,
        ownerLogin: "owner",
        body: null,
      },
    ]);

    sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = '${SKETCH}'`);
    expect(await listHiddenTargets(db)).toEqual([]);
  });

  it("制限したスタジオを作品の後に並べる (仮の外しと削除したスタジオは出さない)", async () => {
    await decideSketchModeration(db, OTHER_SKETCH, "hidden", 1);
    await decideStudioModeration(db, STUDIO, "hidden", 1);
    sqlite.exec(
      `UPDATE studios SET moderation_hold = 'pending' WHERE id = '${SKETCH}'`
    );
    expect(await listHiddenTargets(db)).toEqual([
      {
        targetType: "sketch",
        targetId: OTHER_SKETCH,
        title: `title ${OTHER_SKETCH}`,
        ownerLogin: "owner",
        body: null,
      },
      {
        targetType: "studio",
        targetId: STUDIO,
        title: `studio ${STUDIO}`,
        ownerLogin: "owner",
        body: null,
      },
    ]);

    sqlite.exec(`UPDATE studios SET deleted_at = 1 WHERE id = '${STUDIO}'`);
    expect(
      (await listHiddenTargets(db)).map((entry) => entry.targetType)
    ).toEqual(["sketch"]);
  });
});

describe("submitStudioReport (#529)", () => {
  it("同じ人の通報は 1 件で、別々の人の未処理の通報が閾値に達したら仮に外す", async () => {
    await reportStudio(REPORTERS[0]);
    await reportStudio(REPORTERS[0], STUDIO, 2);
    expect(openReports(STUDIO, "studio")).toBe(1);

    for (const reporter of REPORTERS.slice(1, REPORT_HOLD_THRESHOLD - 1)) {
      await reportStudio(reporter);
    }
    expect(studioHold()).toBeNull();
    await reportStudio(LAST_REPORTER);
    expect(studioHold()).toBe("pending");
  });

  it("運営の制限を仮の外しで上書きしない", async () => {
    await decideStudioModeration(db, STUDIO, "hidden", 1);
    for (const reporter of REPORTERS) await reportStudio(reporter);
    expect(studioHold()).toBe("hidden");
  });

  it("作品とスタジオの通報は、ID が同じ文字列でも数え合わない", async () => {
    // 作品 SKETCH に閾値の 1 つ手前まで、同じ ID のスタジオに 1 件。
    for (const reporter of REPORTERS.slice(0, REPORT_HOLD_THRESHOLD - 1)) {
      await report(reporter);
    }
    await reportStudio(LAST_REPORTER, SKETCH);
    expect(hold(SKETCH)).toBeNull();
    expect(studioHold(SKETCH)).toBeNull();
    expect(openReports(SKETCH, "sketch")).toBe(REPORT_HOLD_THRESHOLD - 1);
    expect(openReports(SKETCH, "studio")).toBe(1);
  });
});

describe("decideStudioModeration (#529)", () => {
  it("処分を書き、そのスタジオの未処理の通報だけを片付ける", async () => {
    await reportStudio(REPORTERS[0]);
    await reportStudio(REPORTERS[0], SKETCH);
    await report(REPORTERS[0], SKETCH);

    expect(await decideStudioModeration(db, STUDIO, "hidden", 9)).toBe(true);
    expect(studioHold()).toBe("hidden");
    expect(openReports(STUDIO, "studio")).toBe(0);
    // 同じ ID の作品の通報と、ほかのスタジオの通報は残る。
    expect(openReports(SKETCH, "studio")).toBe(1);
    expect(openReports(SKETCH, "sketch")).toBe(1);
    expect(hold(SKETCH)).toBeNull();

    expect(await decideStudioModeration(db, STUDIO, null, 10)).toBe(true);
    expect(studioHold()).toBeNull();
  });

  it("無いスタジオなら false", async () => {
    expect(
      await decideStudioModeration(db, "Missing000000000", "hidden", 1)
    ).toBe(false);
  });
});

describe("listReportedTargets (#529)", () => {
  it("作品とスタジオを種類を付けて混ぜ、通報の多い順に並べる", async () => {
    await report(REPORTERS[0], OTHER_SKETCH, 10);
    await reportStudio(REPORTERS[0], STUDIO, 1);
    await reportStudio(REPORTERS[1], STUDIO, 2);
    // 作品と同じ ID のスタジオは別の行に束ねる。
    await reportStudio(REPORTERS[2], SKETCH, 3);

    const listed = await listReportedTargets(db);
    expect(listed.map((entry) => [entry.targetType, entry.targetId])).toEqual([
      ["studio", STUDIO],
      ["sketch", OTHER_SKETCH],
      ["studio", SKETCH],
    ]);
    expect(listed[0]).toMatchObject({
      title: `studio ${STUDIO}`,
      ownerLogin: "owner",
      visibility: "unlisted",
      deleted: false,
      hold: null,
    });
    expect(listed[0]?.reports.map((entry) => entry.reporterLogin)).toEqual([
      "r3",
      "r2",
    ]);
  });
});

describe("reports の作り直し (#535 / migrations/0051)", () => {
  it("感想の通報を受け付け、作り直しの後も一意制約と既存の種類が効く", async () => {
    await report(REPORTERS[0]);
    await reportStudio(REPORTERS[0]);
    // 同じ人の同じ対象は 1 行 (一意制約が作り直しで落ちていない)。
    await report(REPORTERS[0]);
    expect(openReports(SKETCH)).toBe(1);
    expect(openReports(STUDIO, "studio")).toBe(1);
    // 知らない種類は今も CHECK が断る。
    expect(() =>
      sqlite.exec(
        `INSERT INTO reports (target_type, target_id, reporter_id, reason, created_at)
         VALUES ('user', 'x', 2, 'spam', 0)`
      )
    ).toThrow();
  });
});
