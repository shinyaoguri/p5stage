/**
 * 共同主催の書き込み (#271)。
 *
 * 誰が誰の主催の立場を変えられるかは、純関数 (`canChangeHost`) と同じ規則を
 * `changeHostRole` の SQL の条件にも持たせてある。API はストアの答えだけで断るので、
 * 書き込みを止めるのはこちらの条件。Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションを全部当てて確かめる (`legal-store.test.ts` と同じやり方)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { changeHostRole } from "../src/lib/studios/store";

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
  });

  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const STUDIO = "studio-hosts-01";
const OTHER_STUDIO = "studio-hosts-02";
const OWNER = 1;
const CO_HOST = 2;
const OTHER_CO_HOST = 3;
const MEMBER = 4;
const OUTSIDER = 5;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // D1 は外部キーを既定で確かめる。
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${OWNER}, 'owner', NULL, 0, 0),
       (${CO_HOST}, 'co-host', NULL, 0, 0),
       (${OTHER_CO_HOST}, 'other-co-host', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  for (const [id, owner] of [
    [STUDIO, OWNER],
    [OTHER_STUDIO, OUTSIDER],
  ] as const) {
    sqlite.exec(
      `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       VALUES ('${id}', ${owner}, 't', '', 'token-${id}', 0, 0)`
    );
  }
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${OWNER}, 'host', 1),
       ('${STUDIO}', ${CO_HOST}, 'host', 2),
       ('${STUDIO}', ${OTHER_CO_HOST}, 'host', 3),
       ('${STUDIO}', ${MEMBER}, 'member', 4),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 1),
       ('${OTHER_STUDIO}', ${OWNER}, 'member', 2)`
  );
});

/** スタジオの所属の行 (user_id → role)。 */
function roles(studioId = STUDIO): Record<number, string> {
  return Object.fromEntries(
    sqlite
      .prepare(
        "SELECT user_id, role FROM studio_members WHERE studio_id = ? ORDER BY user_id"
      )
      .all(studioId)
      .map((row) => [Number(row.user_id), String(row.role)])
  );
}

describe("changeHostRole — 主催にする", () => {
  it("作成者はメンバーを主催にできる。参加した時刻は変えない", async () => {
    expect(await changeHostRole(db, STUDIO, OWNER, MEMBER, "promote")).toBe(
      true
    );
    expect(roles()[MEMBER]).toBe("host");
    const joined = sqlite
      .prepare(
        "SELECT joined_at FROM studio_members WHERE studio_id = ? AND user_id = ?"
      )
      .get(STUDIO, MEMBER);
    expect(Number(joined?.joined_at)).toBe(4);
  });

  it("作成者でない主催は、メンバーを主催にできない", async () => {
    expect(await changeHostRole(db, STUDIO, CO_HOST, MEMBER, "promote")).toBe(
      false
    );
    expect(roles()[MEMBER]).toBe("member");
  });

  it("メンバーは自分を主催にできない", async () => {
    expect(await changeHostRole(db, STUDIO, MEMBER, MEMBER, "promote")).toBe(
      false
    );
    expect(roles()[MEMBER]).toBe("member");
  });

  it("非所属者は主催にする対象にならない (所属の行を作らない)", async () => {
    expect(await changeHostRole(db, STUDIO, OWNER, OUTSIDER, "promote")).toBe(
      false
    );
    expect(roles()[OUTSIDER]).toBeUndefined();
  });

  it("別のスタジオの作成者は、このスタジオで誰も主催にできない", async () => {
    // OUTSIDER は OTHER_STUDIO の作成者。OWNER はそこではメンバー。
    expect(await changeHostRole(db, STUDIO, OUTSIDER, MEMBER, "promote")).toBe(
      false
    );
    expect(
      await changeHostRole(db, OTHER_STUDIO, OWNER, OWNER, "promote")
    ).toBe(false);
    expect(roles(OTHER_STUDIO)[OWNER]).toBe("member");
  });
});

describe("changeHostRole — 主催から外す・降りる", () => {
  it("作成者は共同主催を外せる。所属は残り、メンバーに戻る", async () => {
    expect(await changeHostRole(db, STUDIO, OWNER, CO_HOST, "demote")).toBe(
      true
    );
    expect(roles()[CO_HOST]).toBe("member");
  });

  it("共同主催は自分で降りられる", async () => {
    expect(await changeHostRole(db, STUDIO, CO_HOST, CO_HOST, "demote")).toBe(
      true
    );
    expect(roles()[CO_HOST]).toBe("member");
  });

  it("共同主催は、ほかの共同主催を外せない", async () => {
    expect(
      await changeHostRole(db, STUDIO, CO_HOST, OTHER_CO_HOST, "demote")
    ).toBe(false);
    expect(roles()[OTHER_CO_HOST]).toBe("host");
  });

  it("作成者は誰からも (自分からも) 外されない", async () => {
    expect(await changeHostRole(db, STUDIO, CO_HOST, OWNER, "demote")).toBe(
      false
    );
    expect(await changeHostRole(db, STUDIO, OWNER, OWNER, "demote")).toBe(
      false
    );
    expect(roles()[OWNER]).toBe("host");
  });

  it("メンバーは外す対象にならない", async () => {
    expect(await changeHostRole(db, STUDIO, OWNER, MEMBER, "demote")).toBe(
      false
    );
    expect(roles()[MEMBER]).toBe("member");
  });

  it("非所属者は誰も外せない", async () => {
    expect(await changeHostRole(db, STUDIO, OUTSIDER, CO_HOST, "demote")).toBe(
      false
    );
    expect(roles()[CO_HOST]).toBe("host");
  });
});
