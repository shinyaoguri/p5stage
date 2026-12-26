/**
 * 期限の切れたセッションの回収 (#1284)。期限の内にある行は残し、1 起動の上限で止まって続きは次の
 * 起動が消す。実際のマイグレーションを当てた SQLite で確かめる。
 */

import type { DatabaseSync } from "node:sqlite";

import { beforeEach, expect, it, vi } from "vitest";

import {
  purgeExpiredSessions,
  SESSION_PURGE_BATCH,
  SESSION_PURGE_MAX_ROUNDS,
} from "../src/lib/session/retention";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;

/** `expiresAt` に切れるセッションを `n` 件入れる。 */
function add(prefix: string, expiresAt: number, n: number): void {
  sqlite
    .prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)
       INSERT INTO sessions (id, user_id, token_ciphertext, token_iv, created_at, expires_at)
       SELECT ? || i, 1, x'00', x'00', 0, ? FROM seq`
    )
    .run(n, prefix, expiresAt);
}

function ids(): unknown[] {
  return sqlite
    .prepare("SELECT id FROM sessions ORDER BY id")
    .all()
    .map((row) => row.id);
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  sqlite = migratedSqlite();
  sqlite.exec(
    "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (1, 'author', NULL, 0, 0)"
  );
});

it("期限の切れた行だけを消す", async () => {
  add("old", NOW - 1, 1);
  add("due", NOW, 1);
  add("live", NOW + 1, 1);
  expect(await purgeExpiredSessions(asD1(sqlite), NOW)).toBe(2);
  expect(ids()).toEqual(["live1"]);
  expect(await purgeExpiredSessions(asD1(sqlite), NOW)).toBe(0);
});

it("1 起動の上限で止まり、続きは次の起動が消す", async () => {
  const most = SESSION_PURGE_BATCH * SESSION_PURGE_MAX_ROUNDS;
  add("old", NOW - 1, most + 1);
  expect(await purgeExpiredSessions(asD1(sqlite), NOW)).toBe(most);
  expect(await purgeExpiredSessions(asD1(sqlite), NOW)).toBe(1);
  expect(ids()).toEqual([]);
});
