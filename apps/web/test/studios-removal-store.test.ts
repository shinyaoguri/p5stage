/**
 * スタジオの削除と、メンバーを外す操作 (#364 / ADR 0072)。
 *
 * 誰が消せるか・外せるかの規則は `access.ts` の純関数と同じものを SQL の条件にも持つ。
 * 削除したスタジオがどの読み書きからも「無い」と同じに見えること、外した人が招待 URL
 * からも「参加する」からも戻れず、主催の「戻す」でだけ戻ることを、`node:sqlite` に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  changeHostRole,
  deleteEntry,
  deleteStudio,
  getEntryContext,
  getInviteTarget,
  getMembershipRole,
  isRemovedFrom,
  joinByInviteToken,
  joinOpenStudio,
  listRemovedMembers,
  listStudiosForUser,
  listSubmitTargets,
  loadStudioPage,
  regenerateInviteToken,
  removeMember,
  restoreMember,
  upsertEntry,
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

const STUDIO = "studio-remove01";
const OTHER_STUDIO = "studio-remove02";
const COLLECTION = "collection-rm01";
const TOKEN = "token-remove-01";
const OWNER = 1;
const CO_HOST = 2;
const MEMBER = 3;
const OTHER_MEMBER = 4;
const OUTSIDER = 5;
const SKETCH = "MemberSketch0001";

let sqlite: DatabaseSync;
let db: D1Database;

function members(studioId: string): { user_id: number; role: string }[] {
  return sqlite
    .prepare(
      "SELECT user_id, role FROM studio_members WHERE studio_id = ? ORDER BY user_id"
    )
    .all(studioId)
    .map((row) => ({ ...row }) as { user_id: number; role: string });
}

function removals(studioId: string): number[] {
  return sqlite
    .prepare(
      "SELECT user_id FROM studio_removed_members WHERE studio_id = ? ORDER BY user_id"
    )
    .all(studioId)
    .map((row) => Number(row.user_id));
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
       (${OTHER_MEMBER}, 'other', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  // 誰でも参加できる (unlisted + open) スタジオにして、両方の参加の経路を試せるようにする。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, join_policy, created_at, updated_at) VALUES
       ('${STUDIO}', ${OWNER}, 'S', '', '${TOKEN}', 'unlisted', 'open', 0, 0),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'O', '', 'token-remove-02', 'members', 'invite', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${OWNER}, 'host', 1),
       ('${STUDIO}', ${CO_HOST}, 'host', 2),
       ('${STUDIO}', ${MEMBER}, 'member', 3),
       ('${STUDIO}', ${OTHER_MEMBER}, 'member', 4),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 1),
       ('${OTHER_STUDIO}', ${MEMBER}, 'member', 2)`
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

describe("removeMember", () => {
  it("主催はメンバーを外せ、外した記録が残る", async () => {
    expect(await removeMember(db, STUDIO, CO_HOST, MEMBER, 100)).toBe(true);
    expect(members(STUDIO).map((row) => row.user_id)).toEqual([
      OWNER,
      CO_HOST,
      OTHER_MEMBER,
    ]);
    expect(removals(STUDIO)).toEqual([MEMBER]);
    expect(await isRemovedFrom(db, STUDIO, MEMBER)).toBe(true);
    expect(await getMembershipRole(db, STUDIO, MEMBER)).toBeNull();
  });

  it("外した人が出した作品はコレクションに残る", async () => {
    await removeMember(db, STUDIO, OWNER, MEMBER, 100);
    const page = await loadStudioPage(db, STUDIO, OWNER);
    expect(
      page?.collections[0]?.entries.map((entry) => entry.sketch.id)
    ).toEqual([SKETCH]);
  });

  it("メンバー・非所属者は外せず、何も変わらない", async () => {
    expect(await removeMember(db, STUDIO, OTHER_MEMBER, MEMBER, 100)).toBe(
      false
    );
    expect(await removeMember(db, STUDIO, OUTSIDER, MEMBER, 100)).toBe(false);
    expect(removals(STUDIO)).toEqual([]);
    expect(members(STUDIO)).toHaveLength(4);
  });

  it("主催 (作成者・共同主催) と自分自身は外す対象にならない", async () => {
    expect(await removeMember(db, STUDIO, OWNER, CO_HOST, 100)).toBe(false);
    expect(await removeMember(db, STUDIO, CO_HOST, OWNER, 100)).toBe(false);
    expect(await removeMember(db, STUDIO, OWNER, OWNER, 100)).toBe(false);
    expect(removals(STUDIO)).toEqual([]);
    expect(members(STUDIO)).toHaveLength(4);
  });

  it("共同主催は、作成者が主催から外した後ならメンバーとして外せる", async () => {
    expect(await changeHostRole(db, STUDIO, OWNER, CO_HOST, "demote")).toBe(
      true
    );
    expect(await removeMember(db, STUDIO, OWNER, CO_HOST, 100)).toBe(true);
    expect(removals(STUDIO)).toEqual([CO_HOST]);
  });

  it("ほかのスタジオの主催は外せず、ほかのスタジオの所属には触らない", async () => {
    expect(await removeMember(db, STUDIO, OUTSIDER, MEMBER, 100)).toBe(false);
    await removeMember(db, STUDIO, OWNER, MEMBER, 100);
    expect(await getMembershipRole(db, OTHER_STUDIO, MEMBER)).toBe("member");
    expect(removals(OTHER_STUDIO)).toEqual([]);
  });
});

describe("外した人は参加し直せない", () => {
  beforeEach(async () => {
    await removeMember(db, STUDIO, OWNER, MEMBER, 100);
  });

  it("招待 URL からは戻れない", async () => {
    expect(await joinByInviteToken(db, STUDIO, TOKEN, MEMBER, 200)).toBeNull();
    expect(await getMembershipRole(db, STUDIO, MEMBER)).toBeNull();
  });

  it("誰でも参加できるスタジオの「参加する」からも戻れない", async () => {
    expect(await joinOpenStudio(db, STUDIO, MEMBER, 200)).toBeNull();
    expect(await getMembershipRole(db, STUDIO, MEMBER)).toBeNull();
  });

  it("ほかの人は今までどおり参加できる", async () => {
    expect(await joinByInviteToken(db, STUDIO, TOKEN, OUTSIDER, 200)).toBe(
      "member"
    );
  });

  it("スタジオのページは見ている人が外されたことを返す", async () => {
    expect((await loadStudioPage(db, STUDIO, MEMBER))?.removed).toBe(true);
    expect((await loadStudioPage(db, STUDIO, OUTSIDER))?.removed).toBe(false);
    expect((await loadStudioPage(db, STUDIO, null))?.removed).toBe(false);
  });
});

describe("restoreMember", () => {
  beforeEach(async () => {
    await removeMember(db, STUDIO, OWNER, MEMBER, 100);
  });

  it("主催が戻すとメンバーとして名簿に戻り、外した記録は消える", async () => {
    expect(await restoreMember(db, STUDIO, CO_HOST, MEMBER, 300)).toBe(true);
    expect(await getMembershipRole(db, STUDIO, MEMBER)).toBe("member");
    expect(removals(STUDIO)).toEqual([]);
    expect(await isRemovedFrom(db, STUDIO, MEMBER)).toBe(false);
  });

  it("メンバー・非所属者は戻せず、何も変わらない", async () => {
    expect(await restoreMember(db, STUDIO, OTHER_MEMBER, MEMBER, 300)).toBe(
      false
    );
    expect(await restoreMember(db, STUDIO, OUTSIDER, MEMBER, 300)).toBe(false);
    expect(removals(STUDIO)).toEqual([MEMBER]);
    expect(await getMembershipRole(db, STUDIO, MEMBER)).toBeNull();
  });

  it("外した記録の無い人は戻す対象にならない (非所属者を足さない)", async () => {
    expect(await restoreMember(db, STUDIO, OWNER, OUTSIDER, 300)).toBe(false);
    expect(await getMembershipRole(db, STUDIO, OUTSIDER)).toBeNull();
  });

  it("外した人の一覧は主催にだけ返る", async () => {
    expect(await listRemovedMembers(db, STUDIO, CO_HOST)).toEqual([
      { userId: MEMBER, login: "member", avatarUrl: null, removedAt: 100 },
    ]);
    expect(await listRemovedMembers(db, STUDIO, OTHER_MEMBER)).toEqual([]);
    expect(await listRemovedMembers(db, STUDIO, OUTSIDER)).toEqual([]);
  });
});

describe("deleteStudio", () => {
  it("共同主催・メンバー・非所属者は消せない", async () => {
    expect(await deleteStudio(db, STUDIO, CO_HOST, 100)).toBe(false);
    expect(await deleteStudio(db, STUDIO, MEMBER, 100)).toBe(false);
    expect(await deleteStudio(db, STUDIO, OUTSIDER, 100)).toBe(false);
    expect(await loadStudioPage(db, STUDIO, OWNER)).not.toBeNull();
  });

  it("作成者が消すと行は残り、2 度目は false", async () => {
    expect(await deleteStudio(db, STUDIO, OWNER, 100)).toBe(true);
    expect(
      sqlite.prepare("SELECT deleted_at FROM studios WHERE id = ?").get(STUDIO)
        ?.deleted_at
    ).toBe(100);
    expect(await deleteStudio(db, STUDIO, OWNER, 200)).toBe(false);
    // コレクションと出された作品の記録も消さずに残す。
    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM studio_entries").get()?.n
    ).toBe(1);
  });

  describe("消したスタジオは、どの読み書きからも無いのと同じ", () => {
    beforeEach(async () => {
      await deleteStudio(db, STUDIO, OWNER, 100);
    });

    it("ページ・招待・所属の一覧・出し先の候補に出ない", async () => {
      expect(await loadStudioPage(db, STUDIO, OWNER)).toBeNull();
      expect(await loadStudioPage(db, STUDIO, null)).toBeNull();
      expect(await getInviteTarget(db, STUDIO, TOKEN)).toBeNull();
      expect(await getMembershipRole(db, STUDIO, MEMBER)).toBeNull();
      expect(
        (await listStudiosForUser(db, MEMBER)).map((row) => row.studio.id)
      ).toEqual([OTHER_STUDIO]);
      expect(await listSubmitTargets(db, MEMBER, SKETCH)).toEqual([]);
      expect(await getEntryContext(db, COLLECTION, MEMBER, null)).toBeNull();
    });

    it("参加できない", async () => {
      expect(
        await joinByInviteToken(db, STUDIO, TOKEN, OUTSIDER, 200)
      ).toBeNull();
      expect(await joinOpenStudio(db, STUDIO, OUTSIDER, 200)).toBeNull();
    });

    it("作品を出すことも外すこともできない", async () => {
      expect(
        await upsertEntry(
          db,
          {
            collectionId: COLLECTION,
            sketchId: SKETCH,
            addedBy: MEMBER,
            revision: "rev2",
            kind: "entry",
            hideCode: false,
            gistCloneNotice: false,
          },
          200
        )
      ).toBe(false);
      expect(await deleteEntry(db, COLLECTION, SKETCH, MEMBER, 0)).toBe(false);
    });

    it("主催の操作も、メンバーを外す・戻すも効かない", async () => {
      expect(await regenerateInviteToken(db, STUDIO, OWNER, 200)).toBeNull();
      expect(await changeHostRole(db, STUDIO, OWNER, MEMBER, "promote")).toBe(
        false
      );
      expect(await changeHostRole(db, STUDIO, CO_HOST, CO_HOST, "demote")).toBe(
        false
      );
      expect(await removeMember(db, STUDIO, OWNER, MEMBER, 200)).toBe(false);
      expect(await listRemovedMembers(db, STUDIO, OWNER)).toEqual([]);
    });
  });
});
