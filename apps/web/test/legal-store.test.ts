/**
 * 利用規約への同意の記録 (#290 / ADR 0045)。
 *
 * 約束は「追記だけ」— 同意は版ごとに残り、同じ版への二度目の同意で最初の時刻が
 * 上書きされない。どちらも SQL の中にある性質なので、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーション (0001・0026) を当てて確かめる
 * (`views-store.test.ts` と同じやり方)。
 */

import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  hasAcceptedTerms,
  recordTermsAcceptance,
} from "../src/lib/legal/store";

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
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });

  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

function migration(name: string): string {
  return readFileSync(
    new URL(`../migrations/${name}`, import.meta.url),
    "utf8"
  );
}

const USER = 1;
const OTHER = 2;
const V1 = "2027-01-15";
const V2 = "2027-06-01";

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // D1 は外部キーを既定で確かめる。
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(migration("0001_users_and_sessions.sql"));
  sqlite.exec(migration("0026_terms_acceptances.sql"));
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${USER}, 'alice', NULL, 0, 0), (${OTHER}, 'bob', NULL, 0, 0)`
  );
});

/** 同意の行。 */
function rows(): unknown[] {
  return sqlite
    .prepare(
      "SELECT user_id, version, accepted_at FROM terms_acceptances ORDER BY user_id, version"
    )
    .all()
    .map((row) => ({ ...row }));
}

describe("hasAcceptedTerms", () => {
  it("まだ同意していなければ false", async () => {
    expect(await hasAcceptedTerms(db, USER, V1)).toBe(false);
  });

  it("同意した版には true", async () => {
    await recordTermsAcceptance(db, USER, V1, 100);

    expect(await hasAcceptedTerms(db, USER, V1)).toBe(true);
  });

  it("古い版への同意は、新しい版への同意として数えない", async () => {
    await recordTermsAcceptance(db, USER, V1, 100);

    expect(await hasAcceptedTerms(db, USER, V2)).toBe(false);
  });

  it("ほかの人の同意は数えない", async () => {
    await recordTermsAcceptance(db, OTHER, V1, 100);

    expect(await hasAcceptedTerms(db, USER, V1)).toBe(false);
  });
});

describe("recordTermsAcceptance", () => {
  it("同じ版へ二度同意しても行は 1 つで、最初の同意時刻が残る", async () => {
    await recordTermsAcceptance(db, USER, V1, 100);
    await recordTermsAcceptance(db, USER, V1, 200);

    expect(rows()).toEqual([{ user_id: USER, version: V1, accepted_at: 100 }]);
  });

  it("版を上げて同意し直すと、古い版の行も残る (誰がどの版にいつ同意したかを辿れる)", async () => {
    await recordTermsAcceptance(db, USER, V1, 100);
    await recordTermsAcceptance(db, USER, V2, 300);

    expect(rows()).toEqual([
      { user_id: USER, version: V1, accepted_at: 100 },
      { user_id: USER, version: V2, accepted_at: 300 },
    ]);
  });

  it("知らない利用者の同意は記録できない (外部キー)", async () => {
    await expect(recordTermsAcceptance(db, 999, V1, 100)).rejects.toThrow();
    expect(rows()).toEqual([]);
  });
});
