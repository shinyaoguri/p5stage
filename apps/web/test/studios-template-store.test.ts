/**
 * コレクションの雛形と、雛形からの派生の系譜 (#276 / ADR 0060)。
 *
 * 雛形の読み書き・複製、スタジオのページに雛形を返す相手、系譜を辿る範囲 (主催だけ・
 * 孫まで・所属者の作品だけ・削除した作品は除く) を、`node:sqlite` に実際の
 * マイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  checkTemplate,
  createCollection,
  duplicateStudio,
  getCollectionTemplateId,
  loadCollectionLineage,
  loadStudioPage,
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

const STUDIO = "studio-template1";
const OTHER_STUDIO = "studio-template2";
const HOST = 1;
const MEMBER_A = 2;
const MEMBER_B = 3;
const OUTSIDER = 4;
const TEMPLATE = "TemplateByHost01";
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;
let collectionId: string;

/** 作品を足す。派生元を渡せば派生にする。 */
function sketch(
  id: string,
  owner: number,
  createdAt: number,
  forkedFrom: string | null = null
): void {
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision,
                           forked_from_sketch_id, created_at, updated_at)
     VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', 'unlisted', 'rev',
             ${forkedFrom === null ? "NULL" : `'${forkedFrom}'`}, ${createdAt}, ${createdAt})`
  );
}

const input = (templateSketchId: string | null) => ({
  title: "第 1 回",
  description: "",
  deadlineAt: null,
  draft: false,
  hostsOnly: false,
  templateSketchId,
  opensAt: null,
  closeAtDeadline: false,
  entryLimit: null,
  publicOnly: false,
  shareWork: false,
});

beforeEach(async () => {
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
       (${MEMBER_B}, 'member-b', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  // URL を知る人にも見せるスタジオ (非所属者に雛形を返さないことを確かめる)。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at) VALUES
       ('${STUDIO}', ${HOST}, 't', '', 'token1', 'unlisted', 0, 0),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'o', '', 'token2', 'members', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER_A}, 'member', 2),
       ('${STUDIO}', ${MEMBER_B}, 'member', 3),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 1)`
  );
  sketch(TEMPLATE, HOST, 10);
  const created = await createCollection(
    db,
    STUDIO,
    HOST,
    input(TEMPLATE),
    NOW
  );
  collectionId = created?.id ?? "";
});

describe("雛形の読み書き", () => {
  it("作るときに持ち、編集で外せ、複製でも写す", async () => {
    expect(await getCollectionTemplateId(db, STUDIO, collectionId)).toBe(
      TEMPLATE
    );
    const copy = await duplicateStudio(
      db,
      STUDIO,
      HOST,
      { title: "次の回", description: "" },
      NOW
    );
    const copied = await loadStudioPage(db, copy?.studio.id ?? "", HOST);
    expect(copied?.collections[0]?.collection.templateSketchId).toBe(TEMPLATE);

    await updateCollection(db, STUDIO, collectionId, HOST, input(null), NOW);
    expect(await getCollectionTemplateId(db, STUDIO, collectionId)).toBeNull();
  });

  it("checkTemplate は新しい雛形だけを確かめ、今の雛形を保つなら通す", async () => {
    sqlite.exec(
      `UPDATE sketches SET gist_deleted_at = 1 WHERE id = '${TEMPLATE}'`
    );
    expect(await checkTemplate(db, TEMPLATE, null)).toBe("frozen");
    expect(await checkTemplate(db, TEMPLATE, TEMPLATE)).toBeNull();
    expect(await checkTemplate(db, "NoSuchSketch0001", null)).toBe("not_found");
    expect(await checkTemplate(db, null, null)).toBeNull();
  });
});

describe("スタジオのページの雛形 (loadStudioPage)", () => {
  it("所属者には雛形を返し、非所属者には返さない", async () => {
    const forMember = await loadStudioPage(db, STUDIO, MEMBER_A);
    expect(forMember?.collections[0]?.template).toMatchObject({
      sketch: { id: TEMPLATE },
      deleted: false,
      frozen: false,
    });
    const forOutsider = await loadStudioPage(db, STUDIO, OUTSIDER);
    expect(forOutsider?.collections[0]?.template).toBeNull();
    const anonymous = await loadStudioPage(db, STUDIO, null);
    expect(anonymous?.collections[0]?.template).toBeNull();
  });

  it("凍結・削除した雛形もフラグを付けて返す", async () => {
    sqlite.exec(
      `UPDATE sketches SET gist_deleted_at = 1 WHERE id = '${TEMPLATE}'`
    );
    expect(
      (await loadStudioPage(db, STUDIO, MEMBER_A))?.collections[0]?.template
    ).toMatchObject({ frozen: true, deleted: false });
    sqlite.exec(`UPDATE sketches SET deleted_at = 2 WHERE id = '${TEMPLATE}'`);
    expect(
      (await loadStudioPage(db, STUDIO, MEMBER_A))?.collections[0]?.template
    ).toMatchObject({ deleted: true });
  });
});

describe("系譜 (loadCollectionLineage)", () => {
  beforeEach(async () => {
    sketch("ChildOfMemberA01", MEMBER_A, 20, TEMPLATE);
    sketch("ChildOfMemberB01", MEMBER_B, 15, TEMPLATE);
    sketch("GrandchildByB001", MEMBER_B, 30, "ChildOfMemberA01");
    sketch("GreatGrandchild1", MEMBER_A, 40, "GrandchildByB001");
    sketch("ChildOfOutsider1", OUTSIDER, 25, TEMPLATE);
    sketch("UnderOutsiderA01", MEMBER_A, 35, "ChildOfOutsider1");
    // 孫の段でも、所属していない人の作品と削除した作品は並べない。
    sketch("OutsiderGrandkid", OUTSIDER, 31, "ChildOfMemberA01");
    sketch("DeletedGrandkid1", MEMBER_B, 32, "ChildOfMemberA01");
    sqlite.exec(
      `UPDATE sketches SET deleted_at = 50 WHERE id = 'DeletedGrandkid1'`
    );
    sketch("DeletedChildA001", MEMBER_A, 26, TEMPLATE);
    sketch("UnderDeletedB001", MEMBER_B, 36, "DeletedChildA001");
    sqlite.exec(
      `UPDATE sketches SET deleted_at = 50 WHERE id = 'DeletedChildA001'`
    );
    await upsertEntry(
      db,
      {
        collectionId,
        sketchId: "ChildOfMemberA01",
        addedBy: MEMBER_A,
        revision: "rev",
        kind: "entry",
        hideCode: false,
        gistCloneNotice: false,
      },
      NOW
    );
  });

  it("所属者の派生を、子と孫まで浅い順・古い順で返し、出したかどうかを付ける", async () => {
    const lineage = await loadCollectionLineage(db, STUDIO, collectionId, HOST);
    expect(lineage?.template?.sketch.id).toBe(TEMPLATE);
    expect(
      lineage?.entries.map((entry) => [
        entry.id,
        entry.parentId,
        entry.depth,
        entry.submitted,
      ])
    ).toEqual([
      ["ChildOfMemberB01", TEMPLATE, 1, false],
      ["ChildOfMemberA01", TEMPLATE, 1, true],
      ["GrandchildByB001", "ChildOfMemberA01", 2, false],
    ]);
    expect(lineage?.truncated).toBe(false);
  });

  it("メンバー・非所属者・別のスタジオの主催には null", async () => {
    expect(
      await loadCollectionLineage(db, STUDIO, collectionId, MEMBER_A)
    ).toBeNull();
    expect(
      await loadCollectionLineage(db, STUDIO, collectionId, OUTSIDER)
    ).toBeNull();
    expect(
      await loadCollectionLineage(db, OTHER_STUDIO, collectionId, OUTSIDER)
    ).toBeNull();
  });

  it("雛形の無いコレクションは、派生も空", async () => {
    await updateCollection(db, STUDIO, collectionId, HOST, input(null), NOW);
    expect(
      await loadCollectionLineage(db, STUDIO, collectionId, HOST)
    ).toMatchObject({ template: null, entries: [], truncated: false });
  });
});
