/**
 * GitHub のユーザー名を変えた人を、前の名前からも引けること (#1497)。
 *
 * 名前を変えたことは、本人が次にログインしたときに分かる。前の名前は、今その名前を使っている人が
 * p5stage にいないときだけ効く。
 */
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deriveTokenKey } from "../src/lib/session/crypto";
import { createSession } from "../src/lib/session/store";
import { getUserByLogin } from "../src/lib/users/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

let sqlite: DatabaseSync;
let db: D1Database;
let key: CryptoKey;

beforeEach(async () => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  key = await deriveTokenKey("dummy");
});
afterEach(() => sqlite.close());

const signIn = (id: number, login: string, now: number) =>
  createSession(db, key, { id, login, avatarUrl: null }, "dummy", now);

const found = async (login: string) => {
  const user = await getUserByLogin(db, login);
  return user === null ? null : [user.id, user.login];
};

describe("前のユーザー名", () => {
  it("名前を変えて次にログインすると、前の名前からも今の人が引ける", async () => {
    await signIn(1, "old-name", 1000);
    await signIn(1, "new-name", 2000);

    expect(await found("new-name")).toEqual([1, "new-name"]);
    expect(await found("old-name")).toEqual([1, "new-name"]);
    // GitHub と同じく、大文字と小文字を区別しない。
    expect(await found("Old-Name")).toEqual([1, "new-name"]);
  });

  it("2 回変えても、どちらの名前からも今の名前に着く", async () => {
    await signIn(1, "first", 1000);
    await signIn(1, "second", 2000);
    await signIn(1, "third", 3000);

    expect(await found("first")).toEqual([1, "third"]);
    expect(await found("second")).toEqual([1, "third"]);
  });

  it("前の名前を別の人が使い始めたら、その人を返す", async () => {
    await signIn(1, "shared", 1000);
    await signIn(1, "moved", 2000);
    await signIn(2, "shared", 3000);

    expect(await found("shared")).toEqual([2, "shared"]);
  });

  it("同じ名前だった人が 2 人いれば、後に使っていた人を返す", async () => {
    // 1 は名前を変えた後しばらくログインせず、その間に 2 が同じ名前を使って手放した。
    await signIn(1, "shared", 1000);
    await signIn(2, "shared", 2000);
    await signIn(2, "two", 3000);
    await signIn(1, "one", 4000);

    expect(await found("shared")).toEqual([2, "two"]);
  });

  it("大文字と小文字だけの変更と、同じ名前のログインでは何も覚えない", async () => {
    await signIn(1, "same", 1000);
    await signIn(1, "Same", 2000);
    await signIn(1, "Same", 3000);

    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM user_former_logins").get()
    ).toEqual({ n: 0 });
  });

  it("誰も使ったことのない名前は見つからない", async () => {
    await signIn(1, "someone", 1000);
    expect(await found("nobody")).toBeNull();
  });
});
