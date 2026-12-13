/**
 * 「主催だけ」と「コードを隠す」の読み書き (#273 / ADR 0055)。
 *
 * 作品の行を読むのは `loadStudioPage` だけなので、主催だけのコレクションの絞り込みは
 * そこで HTML に出る前に効いていなければならない。書き込みは主催だけ・ピックだけの
 * 約束を SQL の条件と表の CHECK で守る。Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  createCollection,
  duplicateStudio,
  loadStudioPage,
  revealCollection,
  updateCollection,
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
  const isRead = (sql: string) => /^\s*SELECT/i.test(sql);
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

const STUDIO = "studio-hidden-001";
const COLLECTION = "collection-hide01";
const HOST = 1;
const MEMBER_A = 2;
const MEMBER_B = 3;
const A_WORK = "SketchByMemberA1";
const A_PUBLIC = "SketchByMemberA2";
const B_WORK = "SketchByMemberB1";
const HOST_PICK = "SketchByHost0001";
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;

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
       (${HOST}, 'host', NULL, 0, 0),
       (${MEMBER_A}, 'member-a', NULL, 0, 0),
       (${MEMBER_B}, 'member-b', NULL, 0, 0)`
  );
  // URL を知る人が見られるスタジオ。外に開いた後に出された作品も、主催だけが先に立つか確かめる。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 'unlisted', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER_A}, 'member', 2),
       ('${STUDIO}', ${MEMBER_B}, 'member', 3)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, hosts_only, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '試験', '', 0, NULL, 0, 1, 0, 0)`
  );
  for (const [id, owner, visibility] of [
    [A_WORK, MEMBER_A, "unlisted"],
    [A_PUBLIC, MEMBER_A, "public"],
    [B_WORK, MEMBER_B, "unlisted"],
    [HOST_PICK, HOST, "unlisted"],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', '${visibility}', 'rev', 0, 0)`
    );
  }
});

async function add(
  sketchId: string,
  addedBy: number,
  kind: "entry" | "pick",
  hideCode = false
): Promise<boolean> {
  return upsertEntry(
    db,
    {
      collectionId: COLLECTION,
      sketchId,
      addedBy,
      revision: "rev",
      kind,
      hideCode,
      gistCloneNotice: false,
    },
    NOW
  );
}

/** その人のスタジオページに出る、このコレクションの作品 ID。 */
async function shownTo(viewerId: number | null): Promise<string[]> {
  const page = await loadStudioPage(db, STUDIO, viewerId);
  return (
    page?.collections
      .find((item) => item.collection.id === COLLECTION)
      ?.entries.map((item) => item.entry.sketchId)
      .sort() ?? []
  );
}

describe("主催だけのコレクションの読み出し (loadStudioPage)", () => {
  beforeEach(async () => {
    await add(A_WORK, MEMBER_A, "entry");
    await add(A_PUBLIC, MEMBER_A, "entry");
    await add(B_WORK, MEMBER_B, "entry");
    await add(HOST_PICK, HOST, "pick");
  });

  it("主催には全部見える", async () => {
    expect(await shownTo(HOST)).toEqual(
      [A_PUBLIC, A_WORK, B_WORK, HOST_PICK].sort()
    );
  });

  it("メンバーには自分が出した作品と主催のピックだけ", async () => {
    expect(await shownTo(MEMBER_A)).toEqual(
      [A_PUBLIC, A_WORK, HOST_PICK].sort()
    );
    expect(await shownTo(MEMBER_B)).toEqual([B_WORK, HOST_PICK].sort());
  });

  it("非所属者には、公開の作品や外に開いた後の作品でもメンバーの作品は出ない", async () => {
    // A_PUBLIC は公開で、unlisted のスタジオに出したので exposed でもある。
    // 主催のピックは今の規則 (外に開いた後に置いたので exposed) で見える。
    expect(await shownTo(null)).toEqual([HOST_PICK]);
  });

  it("メンバーに見せると、メンバーにも非所属者にも今の規則で見える", async () => {
    expect(await revealCollection(db, STUDIO, COLLECTION, HOST, NOW)).toBe(
      true
    );
    expect(await shownTo(MEMBER_B)).toEqual(
      [A_PUBLIC, A_WORK, B_WORK, HOST_PICK].sort()
    );
    // 非所属者には exposed の行 (unlisted の間に出した) が見える。
    expect(await shownTo(null)).toEqual(
      [A_PUBLIC, A_WORK, B_WORK, HOST_PICK].sort()
    );
  });
});

describe("revealCollection", () => {
  it("メンバーには見せる操作ができない", async () => {
    expect(await revealCollection(db, STUDIO, COLLECTION, MEMBER_A, NOW)).toBe(
      false
    );
    expect(
      sqlite
        .prepare("SELECT hosts_only FROM studio_collections WHERE id = ?")
        .get(COLLECTION)?.hosts_only
    ).toBe(1);
  });

  it("別のスタジオの ID を添えても見せられない", async () => {
    expect(
      await revealCollection(db, "other-studio-001", COLLECTION, HOST, NOW)
    ).toBe(false);
  });
});

describe("コレクションの主催だけの設定", () => {
  it("作るとき・直すときに持ち、複製でも写す", async () => {
    const created = await createCollection(
      db,
      STUDIO,
      HOST,
      {
        title: "審査",
        description: "",
        deadlineAt: null,
        draft: false,
        hostsOnly: true,
        templateSketchId: null,
        opensAt: null,
        closeAtDeadline: false,
        entryLimit: null,
        publicOnly: false,
        shareWork: false,
      },
      NOW
    );
    expect(created?.hostsOnly).toBe(true);

    expect(
      await updateCollection(
        db,
        STUDIO,
        created?.id ?? "",
        HOST,
        {
          title: "審査",
          description: "",
          deadlineAt: null,
          draft: false,
          hostsOnly: false,
          templateSketchId: null,
          opensAt: null,
          closeAtDeadline: false,
          entryLimit: null,
          publicOnly: false,
          shareWork: false,
        },
        NOW
      )
    ).toBe(true);
    expect(
      sqlite
        .prepare("SELECT hosts_only FROM studio_collections WHERE id = ?")
        .get(created?.id ?? "")?.hosts_only
    ).toBe(0);

    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    expect(
      sqlite
        .prepare(
          "SELECT title, hosts_only FROM studio_collections WHERE studio_id = ? ORDER BY position"
        )
        .all(copy?.studio.id ?? "")
        .map((row) => ({ ...row }))
    ).toEqual([
      { title: "試験", hosts_only: 1 },
      { title: "審査", hosts_only: 0 },
    ]);
  });
});

describe("コードを隠すピック (upsertEntry)", () => {
  function hideCodeOf(sketchId: string): unknown {
    return sqlite
      .prepare(
        "SELECT hide_code FROM studio_entries WHERE collection_id = ? AND sketch_id = ?"
      )
      .get(COLLECTION, sketchId)?.hide_code;
  }

  it("ピックに付けて記録し、置き直しで外せる", async () => {
    expect(await add(HOST_PICK, HOST, "pick", true)).toBe(true);
    expect(hideCodeOf(HOST_PICK)).toBe(1);
    const page = await loadStudioPage(db, STUDIO, MEMBER_A);
    expect(
      page?.collections[0]?.entries.find(
        (item) => item.entry.sketchId === HOST_PICK
      )?.entry.hideCode
    ).toBe(true);

    expect(await add(HOST_PICK, HOST, "pick", false)).toBe(true);
    expect(hideCodeOf(HOST_PICK)).toBe(0);
  });

  it("メンバーが出した作品には付けられない (表が断る)", async () => {
    await expect(add(A_WORK, MEMBER_A, "entry", true)).rejects.toThrow(/CHECK/);
  });
});
