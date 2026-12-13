/**
 * 作品の検索索引 (`sketch_search`) を同期するトリガー (migrations/0012・0055)。
 *
 * 見ているのは 2 つ。**どの同期も検索表を全走査しないこと**と、**作成・説明・タグ・削除に
 * 索引が追従すること**。前者を外すと、作品が増えるほど保存や作成が遅くなる (#782 — 作成の
 * トリガーが索引に無い `sketch_id` で既存行を消していて、作品 5 万件で 1 件 10 ms かかった)。
 *
 * トリガーの中の文は `EXPLAIN QUERY PLAN` に直接かけられない (`EXPLAIN QUERY PLAN INSERT …` は
 * トリガーの中まで降りない) ので、`sqlite_master` からトリガーの本文を取り出し、`new.x` / `old.x`
 * を束縛変数に置き換えて 1 文ずつ計画を取る。Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションをすべて当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const OWNER = 7;

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  db.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${OWNER}, 'author', NULL, 0, 0)`
  );
});

interface SearchTrigger {
  readonly name: string;
  readonly statements: readonly string[];
}

/** 検索表に触るトリガーと、その本文の文 (`new.x` / `old.x` は `?` に置き換え済み)。 */
function searchTriggers(): SearchTrigger[] {
  const rows = db
    .prepare(
      `SELECT name, sql FROM sqlite_master
        WHERE type = 'trigger' AND sql LIKE '%sketch_search%'
        ORDER BY name`
    )
    .all() as unknown as { name: string; sql: string }[];
  return rows.map(({ name, sql }) => {
    const code = sql.replace(/--[^\n]*/g, "");
    const begin = code.search(/\bBEGIN\b/i);
    const end = code.search(/\bEND\s*$/i);
    const statements = code
      .slice(begin + "BEGIN".length, end)
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement !== "")
      .map((statement) => statement.replace(/\b(?:new|old)\.\w+/gi, "?"));
    return { name, statements };
  });
}

/** 文の計画のうち、検索表を絞り込みなしで読む行 (`INDEX 0:` の後ろに何も無い)。 */
function searchScans(statement: string): string[] {
  return (
    db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all() as unknown as {
      detail: string;
    }[]
  )
    .map((row) => row.detail)
    .filter((detail) =>
      /^SCAN sketch_search VIRTUAL TABLE INDEX \d+:$/.test(detail)
    );
}

function insertSketch(id: string, title: string, description = ""): void {
  db.prepare(
    `INSERT INTO sketches
       (id, owner_id, gist_id, title, description, visibility, created_at, updated_at)
     VALUES (?, ?, NULL, ?, ?, 'public', 0, 0)`
  ).run(id, OWNER, title, description);
}

/** 語で引いた作品の ID (検索の本体 `searchSketches` と同じく MATCH で引く)。 */
function search(term: string): string[] {
  return (
    db
      .prepare(
        `SELECT sketch_id FROM sketch_search WHERE sketch_search MATCH ?
          ORDER BY sketch_id`
      )
      .all(`"${term}"`) as unknown as { sketch_id: string }[]
  ).map((row) => row.sketch_id);
}

describe("検索の同期トリガーの計画", () => {
  it("作品・タグの作成・更新・削除のトリガーがそろっている (空の集合で通っていない)", () => {
    expect(searchTriggers().map((trigger) => trigger.name)).toEqual([
      "sketch_tags_search_delete",
      "sketch_tags_search_insert",
      "sketches_search_delete",
      "sketches_search_insert",
      "sketches_search_update",
    ]);
  });

  it("どの同期も検索表を全走査しない (#782)", () => {
    const scans = searchTriggers().flatMap(({ name, statements }) =>
      statements.flatMap((statement) =>
        searchScans(statement).map((detail) => `${name}: ${detail}`)
      )
    );
    expect(scans).toEqual([]);
  });

  it("索引に無い列で引く文は全走査として見分けられる (判定そのものが効いている)", () => {
    expect(
      searchScans("DELETE FROM sketch_search WHERE sketch_id = ?")
    ).toHaveLength(1);
    expect(searchScans("DELETE FROM sketch_search WHERE rowid = ?")).toEqual(
      []
    );
  });
});

describe("検索の同期", () => {
  it("作った作品は題と説明で引ける", () => {
    insertSketch("SearchSketch0001", "波打ち際の実験", "粒子が寄せては返す");

    expect(search("波打ち際")).toEqual(["SearchSketch0001"]);
    expect(search("寄せては")).toEqual(["SearchSketch0001"]);
  });

  it("説明を書き換えると、古い語では引けなくなり新しい語で引ける", () => {
    insertSketch("SearchSketch0001", "題", "古い説明の文");
    db.exec(
      `UPDATE sketches SET description = '新しい説明の文'
        WHERE id = 'SearchSketch0001'`
    );

    expect(search("古い説明")).toEqual([]);
    expect(search("新しい説明")).toEqual(["SearchSketch0001"]);
  });

  it("タグを付けると引け、外すと引けなくなる", () => {
    insertSketch("SearchSketch0001", "題");
    db.exec(
      `INSERT INTO sketch_tags (sketch_id, tag, position)
       VALUES ('SearchSketch0001', 'flow-field', 0)`
    );
    expect(search("flow-field")).toEqual(["SearchSketch0001"]);

    db.exec(`DELETE FROM sketch_tags WHERE sketch_id = 'SearchSketch0001'`);
    expect(search("flow-field")).toEqual([]);
  });

  it("作品を消すと索引の行も消える", () => {
    insertSketch("SearchSketch0001", "消える作品");
    db.exec(`DELETE FROM sketches WHERE id = 'SearchSketch0001'`);

    expect(search("消える作品")).toEqual([]);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM sketch_search").get()
    ).toMatchObject({ n: 0 });
  });

  it("0055 の移行は、REPLACE で入れ直した作品が索引に残した古い行を落とす", () => {
    // 0054 までを当てた D1 に、索引の古い行が残った作品を置く。古いトリガーは同じ ID の
    // 行を作成のたびに消していたので REPLACE では作れず、ここでは残った形を直に作る
    // (rowid が作品と食い違う行。手元の永続 D1 に残りうる)。
    const names = readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const old = new DatabaseSync(":memory:");
    for (const name of names.filter((file) => file < "0055")) {
      old.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    old.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${OWNER}, 'author', NULL, 0, 0);
       INSERT INTO sketches
         (id, owner_id, title, visibility, created_at, updated_at)
       VALUES ('SearchSketch0001', ${OWNER}, '入れ直した作品', 'public', 0, 0);
       INSERT INTO sketch_search (rowid, sketch_id, title, description, tags)
       VALUES (999, 'SearchSketch0001', '入れ直した作品', '', '');`
    );
    for (const name of names.filter((file) => file >= "0055")) {
      old.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }

    expect(
      old
        .prepare(
          `SELECT rowid AS r, sketch_id FROM sketch_search
            WHERE sketch_search MATCH '"入れ直した"'`
        )
        .all()
    ).toEqual([
      expect.objectContaining({
        sketch_id: "SearchSketch0001",
        r: (
          old
            .prepare(
              "SELECT rowid AS r FROM sketches WHERE id = 'SearchSketch0001'"
            )
            .get() as { r: number }
        ).r,
      }),
    ]);
  });

  it("作品ごとに索引の行は 1 つで、作品の rowid で引ける", () => {
    insertSketch("SearchSketch0001", "一つ目");
    insertSketch("SearchSketch0002", "二つ目");

    expect(
      db
        .prepare(
          `SELECT s.id FROM sketches s
             JOIN sketch_search f ON f.rowid = s.rowid AND f.sketch_id = s.id
            ORDER BY s.id`
        )
        .all()
        .map((row) => row.id)
    ).toEqual(["SearchSketch0001", "SearchSketch0002"]);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM sketch_search").get()
    ).toMatchObject({ n: 2 });
  });
});
