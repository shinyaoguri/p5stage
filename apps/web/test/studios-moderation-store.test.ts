/**
 * スタジオの運営の処分 (#529 / ADR 0085 の追記) のうち、スタジオの表に効くところ。
 *
 * - **制限した (`hidden`) スタジオには、招待 URL からも「参加する」からも新しく参加できない。**
 *   今いる所属者はそのまま (立場が返る)。仮に外している (`pending`) 間は参加を止めない
 * - **制限したスタジオの説明文 (スタジオ・コレクション) は、主催以外には返さない。** 主催には
 *   編集の原文として返す
 * - **通報の可否に要る状態** (見られるか・主催か) を、削除したスタジオは null で返す
 *
 * `node:sqlite` に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  getStudioReportSubject,
  joinByInviteToken,
  joinOpenStudio,
  loadStudioPage,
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
    // RETURNING 付きの書き込みは行を返す (D1 の first() と同じ)。
    const info = sqlite.prepare(sql).run(...args);
    return { results: [] as never[], meta: { changes: Number(info.changes) } };
  };
  // 系譜は再帰の CTE (`WITH RECURSIVE … SELECT`) で読む。
  const isRead = (sql: string) => /^\s*(?:SELECT|WITH)/i.test(sql);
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

const STUDIO = "studio-moder001";
const MEMBERS_STUDIO = "studio-moder002";
const TOKEN = "token-moder-001";
const OWNER = 1;
const CO_HOST = 2;
const MEMBER = 3;
const OUTSIDER = 4;
const NEWCOMER = 5;

let sqlite: DatabaseSync;
let db: D1Database;

function setHold(hold: "pending" | "hidden" | null, id = STUDIO): void {
  sqlite
    .prepare("UPDATE studios SET moderation_hold = ? WHERE id = ?")
    .run(hold, id);
}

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
       (${OWNER}, 'owner', NULL, 0, 0),
       (${CO_HOST}, 'cohost', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0),
       (${NEWCOMER}, 'newcomer', NULL, 0, 0)`
  );
  // 誰でも参加できる (unlisted + open) スタジオにして、両方の参加の経路を試せるようにする。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, join_policy, created_at, updated_at) VALUES
       ('${STUDIO}', ${OWNER}, 'S', '賞品あり。応募はこちらのフォームから', '${TOKEN}', 'unlisted', 'open', 0, 0),
       ('${MEMBERS_STUDIO}', ${OWNER}, 'M', '', 'token-moder-002', 'members', 'invite', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${OWNER}, 'host', 1),
       ('${STUDIO}', ${CO_HOST}, 'host', 2),
       ('${STUDIO}', ${MEMBER}, 'member', 3),
       ('${MEMBERS_STUDIO}', ${OWNER}, 'host', 1)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES ('collection-md001', '${STUDIO}', 'C', '回の説明', 0, NULL, 0, 0, 0)`
  );
});

describe("参加を止める", () => {
  it("制限したスタジオには、招待 URL からも「参加する」からも新しく参加できない", async () => {
    setHold("hidden");
    expect(await joinByInviteToken(db, STUDIO, TOKEN, NEWCOMER, 10)).toBeNull();
    expect(await joinOpenStudio(db, STUDIO, OUTSIDER, 10)).toBeNull();
    const joined = sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM studio_members WHERE studio_id = ? AND user_id IN (?, ?)"
      )
      .get(STUDIO, NEWCOMER, OUTSIDER)?.n;
    expect(Number(joined)).toBe(0);
  });

  it("今いる所属者は制限しても立場がそのまま返る", async () => {
    setHold("hidden");
    expect(await joinByInviteToken(db, STUDIO, TOKEN, MEMBER, 10)).toBe(
      "member"
    );
    expect(await joinOpenStudio(db, STUDIO, OWNER, 10)).toBe("host");
  });

  it("仮に外している (pending) 間は参加を止めない", async () => {
    setHold("pending");
    expect(await joinByInviteToken(db, STUDIO, TOKEN, NEWCOMER, 10)).toBe(
      "member"
    );
    expect(await joinOpenStudio(db, STUDIO, OUTSIDER, 10)).toBe("member");
  });

  it("制限を解けば、また参加できる", async () => {
    setHold("hidden");
    expect(await joinOpenStudio(db, STUDIO, OUTSIDER, 10)).toBeNull();
    setHold(null);
    expect(await joinOpenStudio(db, STUDIO, OUTSIDER, 11)).toBe("member");
  });
});

describe("説明文を伏せる", () => {
  async function descriptions(viewer: number | null) {
    const page = await loadStudioPage(db, STUDIO, viewer);
    return {
      studio: page?.studio.description,
      collections: page?.collections.map(
        (entry) => entry.collection.description
      ),
    };
  }

  it("制限したスタジオの説明文は、主催以外 (メンバー・非所属・未ログイン) には空で返す", async () => {
    setHold("hidden");
    for (const viewer of [MEMBER, OUTSIDER, null]) {
      expect(await descriptions(viewer)).toEqual({
        studio: "",
        collections: [""],
      });
    }
  });

  it("主催 (共同主催も) には編集の原文として返す", async () => {
    setHold("hidden");
    for (const viewer of [OWNER, CO_HOST]) {
      expect(await descriptions(viewer)).toEqual({
        studio: "賞品あり。応募はこちらのフォームから",
        collections: ["回の説明"],
      });
    }
  });

  it("仮に外している (pending) 間と処分の無いときは伏せない", async () => {
    for (const hold of ["pending", null] as const) {
      setHold(hold);
      expect(await descriptions(OUTSIDER)).toEqual({
        studio: "賞品あり。応募はこちらのフォームから",
        collections: ["回の説明"],
      });
    }
  });

  it("処分の値をスタジオの形に載せて返す", async () => {
    setHold("hidden");
    expect(
      (await loadStudioPage(db, STUDIO, MEMBER))?.studio.moderationHold
    ).toBe("hidden");
  });
});

describe("getStudioReportSubject", () => {
  it("見られるか・主催かを返す", async () => {
    expect(await getStudioReportSubject(db, STUDIO, MEMBER)).toEqual({
      viewable: true,
      host: false,
    });
    expect(await getStudioReportSubject(db, STUDIO, OUTSIDER)).toEqual({
      viewable: true,
      host: false,
    });
    expect(await getStudioReportSubject(db, STUDIO, CO_HOST)).toEqual({
      viewable: true,
      host: true,
    });
    // members のスタジオは非所属者に見えない。
    expect(await getStudioReportSubject(db, MEMBERS_STUDIO, OUTSIDER)).toEqual({
      viewable: false,
      host: false,
    });
  });

  it("無い・削除したスタジオは null", async () => {
    expect(
      await getStudioReportSubject(db, "studio-missing1", MEMBER)
    ).toBeNull();
    sqlite.exec(`UPDATE studios SET deleted_at = 1 WHERE id = '${STUDIO}'`);
    expect(await getStudioReportSubject(db, STUDIO, MEMBER)).toBeNull();
  });
});
