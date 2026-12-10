/**
 * スタジオの中だけで使う名前 (#538 / ADR 0082)。
 *
 * 名前の検証 (前後の空白・NFC・制御文字・40 文字)、見せる範囲 (所属者だけ) と呼び方
 * (「名前 @login」) の純関数に加えて、名乗れるのは本人の所属の行だけ・非所属者には
 * 名前を返さない・外せば行ごと消える・スタジオを論理削除すれば全員分を消す、を
 * `node:sqlite` に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { memberLabel, memberNamesVisible } from "../src/lib/studios/access";
import {
  MEMBER_NAME_MAX_LENGTH,
  parseMemberName,
  parseNameHint,
  StudioInputError,
} from "../src/lib/studios/input";
import {
  deleteStudio,
  joinOpenStudio,
  loadCollectionProgress,
  loadStudioPage,
  removeMember,
  setMemberName,
  updateStudioNameHint,
} from "../src/lib/studios/store";

describe("parseMemberName / parseNameHint", () => {
  it("前後の空白を落とし、空なら未設定 (null) に戻す", () => {
    expect(parseMemberName("  1A23 山田 太郎  ")).toBe("1A23 山田 太郎");
    expect(parseMemberName("   ")).toBeNull();
    expect(parseMemberName("")).toBeNull();
    expect(parseMemberName(null)).toBeNull();
    expect(parseMemberName(undefined)).toBeNull();
  });

  it("NFC に正規化する (濁点の分かれた「が」を 1 文字に)", () => {
    const decomposed = "か\u3099";
    expect(parseMemberName(decomposed)).toBe("が");
  });

  it("改行・タブ・制御文字・表示を入れ替える書式の文字・見えない文字は断る", () => {
    for (const value of [
      "山田\n太郎",
      "山田\t太郎",
      "a\u0000b",
      "a\u202eb",
      "a\u2028b",
      // ゼロ幅スペースだけ・ハングルの埋め草だけの名前 (名乗っていないように見える)
      "\u200b",
      "\u3164",
    ]) {
      expect(() => parseMemberName(value)).toThrow(StudioInputError);
    }
  });

  it("@ で始まる名前は断る (login と見分けにくい)", () => {
    expect(() => parseMemberName("@teacher")).toThrow("@ で始めないで");
    expect(() => parseMemberName("＠teacher")).toThrow(StudioInputError);
    expect(parseMemberName("山田 @ 1 班")).toBe("山田 @ 1 班");
  });

  it("40 文字 (コードポイント) までにする", () => {
    expect(parseMemberName("あ".repeat(MEMBER_NAME_MAX_LENGTH))).toHaveLength(
      MEMBER_NAME_MAX_LENGTH
    );
    expect(() =>
      parseMemberName("あ".repeat(MEMBER_NAME_MAX_LENGTH + 1))
    ).toThrow("40 文字以内");
    // サロゲートペアの絵文字も 1 文字と数える。
    expect(parseMemberName("😀".repeat(MEMBER_NAME_MAX_LENGTH))).not.toBeNull();
  });

  it("文字列でなければ断る。入力例も同じ規則で読む", () => {
    expect(() => parseMemberName(42)).toThrow(StudioInputError);
    expect(parseNameHint(" 学籍番号 氏名 ")).toBe("学籍番号 氏名");
    expect(parseNameHint("")).toBeNull();
    expect(() => parseNameHint("a\nb")).toThrow("名前の入力例");
  });
});

describe("memberNamesVisible / memberLabel", () => {
  it("名前は所属者 (主催とメンバー) にだけ見せる", () => {
    expect(memberNamesVisible("host")).toBe(true);
    expect(memberNamesVisible("member")).toBe(true);
    expect(memberNamesVisible(null)).toBe(false);
  });

  it("どこでも @login を添え、名前が無ければ @login だけにする", () => {
    expect(memberLabel("taro", "山田 太郎")).toBe("山田 太郎 @taro");
    expect(memberLabel("taro", null)).toBe("@taro");
  });
});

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

const STUDIO = "studio-names001";
const COLLECTION = "collection-nm01";
const OWNER = 1;
const MEMBER = 2;
const OTHER = 3;
const OUTSIDER = 4;
const SKETCH = "NameSketch000001";

let sqlite: DatabaseSync;
let db: D1Database;

function nameOf(userId: number): unknown {
  const row = sqlite
    .prepare(
      "SELECT display_name FROM studio_members WHERE studio_id = ? AND user_id = ?"
    )
    .get(STUDIO, userId);
  return row === undefined ? undefined : row.display_name;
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
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OTHER}, 'other', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  // URL を知る人が見られるスタジオにして、非所属者からの見え方を試せるようにする。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, join_policy, created_at, updated_at) VALUES
       ('${STUDIO}', ${OWNER}, 'S', '', 'token-names-001', 'unlisted', 'open', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${OWNER}, 'host', 1),
       ('${STUDIO}', ${MEMBER}, 'member', 2),
       ('${STUDIO}', ${OTHER}, 'member', 3)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', 'C', '', 0, NULL, 0, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
     VALUES ('${SKETCH}', ${MEMBER}, 'gist-${SKETCH}', 'M', 'public', 'rev', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
     VALUES ('${COLLECTION}', '${SKETCH}', ${MEMBER}, 10, 'rev', 'entry')`
  );
});

describe("setMemberName", () => {
  it("名乗れるのは自分の所属の行だけ。非所属者は何も書けない", async () => {
    expect(await setMemberName(db, STUDIO, MEMBER, "山田 太郎")).toBe(true);
    expect(nameOf(MEMBER)).toBe("山田 太郎");
    expect(nameOf(OTHER)).toBeNull();
    expect(await setMemberName(db, STUDIO, OUTSIDER, "なりすまし")).toBe(false);
    expect(nameOf(OUTSIDER)).toBeUndefined();
  });

  it("null で未設定に戻す", async () => {
    await setMemberName(db, STUDIO, MEMBER, "山田 太郎");
    expect(await setMemberName(db, STUDIO, MEMBER, null)).toBe(true);
    expect(nameOf(MEMBER)).toBeNull();
  });

  it("削除したスタジオでは名乗れない", async () => {
    expect(await deleteStudio(db, STUDIO, OWNER, 100)).toBe(true);
    expect(await setMemberName(db, STUDIO, MEMBER, "山田")).toBe(false);
  });
});

describe("名前を見せる範囲", () => {
  it("所属者には名前を返し、非所属者 (URL で見た人・未ログイン) には返さない", async () => {
    await setMemberName(db, STUDIO, OWNER, "先生");
    await setMemberName(db, STUDIO, MEMBER, "山田 太郎");

    const asMember = await loadStudioPage(db, STUDIO, MEMBER);
    expect(
      asMember?.members.map((member) => [member.login, member.displayName])
    ).toEqual([
      ["owner", "先生"],
      ["member", "山田 太郎"],
      ["other", null],
    ]);

    for (const viewer of [OUTSIDER, null]) {
      const page = await loadStudioPage(db, STUDIO, viewer);
      expect(page?.members.map((member) => member.displayName)).toEqual([null]);
    }
  });

  it("進み具合 (主催だけ) には出した人の名前が添わる", async () => {
    await setMemberName(db, STUDIO, MEMBER, "山田 太郎");
    const progress = await loadCollectionProgress(
      db,
      STUDIO,
      COLLECTION,
      OWNER,
      { revisionLimit: 0 }
    );
    expect(progress?.entries.map((entry) => entry.addedByName)).toEqual([
      "山田 太郎",
    ]);
  });
});

describe("所属が終われば名前も消える", () => {
  it("外されたメンバーは行ごと消え、戻しても名前は残らない", async () => {
    await setMemberName(db, STUDIO, MEMBER, "山田 太郎");
    expect(await removeMember(db, STUDIO, OWNER, MEMBER, 50)).toBe(true);
    expect(nameOf(MEMBER)).toBeUndefined();
  });

  it("スタジオを論理削除したら全員分を消す。作成者でなければ何も消さない", async () => {
    await setMemberName(db, STUDIO, OWNER, "先生");
    await setMemberName(db, STUDIO, MEMBER, "山田 太郎");
    expect(await deleteStudio(db, STUDIO, MEMBER, 100)).toBe(false);
    expect(nameOf(MEMBER)).toBe("山田 太郎");

    expect(await deleteStudio(db, STUDIO, OWNER, 100)).toBe(true);
    expect(nameOf(OWNER)).toBeNull();
    expect(nameOf(MEMBER)).toBeNull();
  });

  it("参加し直した人は未設定から始まる", async () => {
    await setMemberName(db, STUDIO, OTHER, "鈴木");
    await removeMember(db, STUDIO, OWNER, OTHER, 50);
    sqlite.exec(
      `DELETE FROM studio_removed_members WHERE studio_id = '${STUDIO}'`
    );
    expect(await joinOpenStudio(db, STUDIO, OTHER, 60)).toBe("member");
    expect(nameOf(OTHER)).toBeNull();
  });
});

describe("updateStudioNameHint", () => {
  it("主催だけが入力例を変えられ、スタジオに載る", async () => {
    expect(await updateStudioNameHint(db, STUDIO, MEMBER, "x", 5)).toBe(false);
    expect(
      await updateStudioNameHint(db, STUDIO, OWNER, "学籍番号 氏名", 5)
    ).toBe(true);
    const page = await loadStudioPage(db, STUDIO, MEMBER);
    expect(page?.studio.nameHint).toBe("学籍番号 氏名");
  });
});
