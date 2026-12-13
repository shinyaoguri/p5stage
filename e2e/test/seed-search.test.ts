/**
 * E2E の種 (`e2e/seed.sql`) を入れ直しても、検索の索引が作品と 1 対 1 のままであること (#782)。
 *
 * ローカルの D1 は実行をまたいで残り、種は毎回当て直される。種がかつて使っていた
 * `INSERT OR REPLACE` は作品の行を**新しい rowid** で作り直し、削除のトリガーを発火させない
 * (`recursive_triggers` は既定で OFF)。索引は rowid で作品と結ぶので、作成のトリガーが
 * 「同じ作品の古い行」を索引に無い列で探して消す必要があり、それが本番の作品の作成を
 * 全走査にしていた。種は UPSERT で**同じ行を書き換える**ので、その掃除は要らない。
 *
 * UPSERT は REPLACE と違って「書いていない列を既定に戻す」ことをしないので、種は upsert の
 * 前に、既にある種の作品の状態を既定へ戻している。その戻し忘れ (後から列や種の作品が
 * 増えたとき) もここで捕まえる。
 *
 * 時刻 (`unixepoch()`) は固定値に置き換え、当て直しの前後を値で比べられるようにする。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { describe, expect, it } from "vitest";

const MIGRATIONS = new URL("../../apps/web/migrations/", import.meta.url);

/** 種。時刻を固定する (2027 年 1 月 15 日ごろ)。 */
const SEED = readFileSync(
  new URL("../seed.sql", import.meta.url),
  "utf8"
).replaceAll("unixepoch()", "1800000000");

function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  return db;
}

type Row = Record<string, SQLOutputValue>;

function sketches(db: DatabaseSync): Row[] {
  return db
    .prepare("SELECT rowid AS _rowid, * FROM sketches ORDER BY id")
    .all();
}

function searchRows(db: DatabaseSync): Row[] {
  return db
    .prepare(
      `SELECT rowid AS _rowid, sketch_id, title, description, tags
         FROM sketch_search ORDER BY rowid`
    )
    .all();
}

/** 語で引いた作品の ID (検索の本体 `searchSketches` と同じく MATCH で引く)。 */
function search(db: DatabaseSync, term: string): string[] {
  return db
    .prepare(
      `SELECT sketch_id FROM sketch_search WHERE sketch_search MATCH ?
        ORDER BY sketch_id`
    )
    .all(`"${term}"`)
    .map((row) => String(row.sketch_id));
}

/** 索引の行のうち、作品の行 (rowid と ID の組) に当たらないもの。 */
function strays(db: DatabaseSync): Row[] {
  return db
    .prepare(
      `SELECT f.rowid, f.sketch_id FROM sketch_search f
        WHERE NOT EXISTS (SELECT 1 FROM sketches s
                           WHERE s.rowid = f.rowid AND s.id = f.sketch_id)`
    )
    .all();
}

describe("E2E の種の入れ直しと検索の索引", () => {
  it("種を 2 回当てても、作品ごとに索引の行は 1 つで、作品の rowid は変わらない", () => {
    const db = migrated();
    db.exec(SEED);
    const before = sketches(db).map((row) => [row.id, row._rowid]);
    db.exec(SEED);

    expect(sketches(db).map((row) => [row.id, row._rowid])).toEqual(before);
    expect(strays(db)).toEqual([]);
    expect(searchRows(db)).toHaveLength(before.length);
    // 公開の種の説明で引いて 1 件 (同じ作品が 2 枚並ばない)。
    expect(search(db, "E2E のための作品")).toEqual(["E2EPublicSketch0"]);
  });

  it("入れ直した後も、説明・タグ・削除に索引が追従する", () => {
    const db = migrated();
    db.exec(SEED);
    db.exec(SEED);

    db.exec(
      `UPDATE sketches SET description = '書き換えた説明の文'
        WHERE id = 'E2EPublicSketch0'`
    );
    expect(search(db, "E2E のための作品")).toEqual([]);
    expect(search(db, "書き換えた説明")).toEqual(["E2EPublicSketch0"]);

    db.exec(
      `INSERT INTO sketch_tags (sketch_id, tag, position)
       VALUES ('E2EForeignSkt001', 'e2e-追従するタグ', 0)`
    );
    expect(search(db, "追従するタグ")).toEqual(["E2EForeignSkt001"]);
    db.exec(`DELETE FROM sketch_tags WHERE sketch_id = 'E2EForeignSkt001'`);
    expect(search(db, "追従するタグ")).toEqual([]);

    db.exec(`DELETE FROM sketch_tags WHERE sketch_id = 'E2EKinSameTag001'`);
    db.exec(`DELETE FROM sketches WHERE id = 'E2EKinSameTag001'`);
    expect(search(db, "関連の同じタグ")).toEqual([]);
    expect(strays(db)).toEqual([]);
  });

  it("当て直すと、テストが書き換えた種の作品は当てた直後の状態へ戻る", () => {
    const db = migrated();
    db.exec(SEED);
    const fresh = { sketches: sketches(db), search: searchRows(db) };

    // 種の作品の全列 (ID 以外) を、E2E が書き換えうるものとして汚す。値の意味や外部キーは
    // 問わない (戻し忘れた列が残ることを見るため) ので、制約を一時的に外す。型だけは
    // STRICT の表なので列に合わせる。
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("PRAGMA ignore_check_constraints = ON");
    const columns = db
      .prepare(
        "SELECT name, type FROM pragma_table_info('sketches') WHERE name <> 'id'"
      )
      .all();
    expect(columns.length).toBeGreaterThan(30);
    for (const { name, type } of columns) {
      const dirty = type === "INTEGER" ? "-1000 - rowid" : "'dirty-' || rowid";
      db.exec(`UPDATE sketches SET "${String(name)}" = ${dirty}`);
    }
    db.exec(SEED);

    expect(sketches(db)).toEqual(fresh.sketches);
    expect(searchRows(db)).toEqual(fresh.search);
  });
});
