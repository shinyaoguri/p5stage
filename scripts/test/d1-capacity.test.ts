/**
 * `d1-capacity.ts` (`npm run measure:d1` — #798) の数え方。
 *
 * - 書き込み行数の数え方が D1 の `rows_written` の規則と同じか (手元の workerd の D1 で確かめた値)
 * - 本体のコードを流したときの書き込み行数が、ADR 0145 の実測 (workerd の D1) と同じになるか
 * - 容量の数え方が DB のページを過不足なく数えるか
 * - 試作の形が、現行と同じ版を残し、同じ素材を引けるか
 */

import { DatabaseSync } from "node:sqlite";

import { beforeAll, describe, expect, it } from "vitest";

import {
  assetSets,
  copyAsShortKeys,
  keptRevisions,
  LEDGER_TABLES,
  loadLedgerCode,
  measureCapacity,
  measureMigration,
  migratedDatabase,
  revisionOf,
  runCodeShape,
  runScenario,
  runSetShape,
  SHORT_KEY_TABLES,
  sumWrites,
  withoutRowidMigration,
  withoutRowidRollback,
  WriteCounter,
  type LedgerCode,
  type Pattern,
  type Scenario,
} from "../d1-capacity.ts";

const SLOW = 120_000;

let code: LedgerCode;
beforeAll(async () => {
  code = await loadLedgerCode();
}, SLOW);

const scenario = (
  assets: number,
  pattern: Pattern,
  overrides: Partial<Scenario> = {}
): Scenario => ({
  assets,
  pattern,
  pinned: false,
  sketches: 3,
  versions: 12,
  days: 1,
  ...overrides,
});

describe("WriteCounter", () => {
  // 手元の workerd の D1 (`wrangler` の getPlatformProxy) で、同じ文の `meta.rows_written` を見た値。
  it("D1 の rows_written と同じ規則で数える", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE t (a TEXT NOT NULL, b TEXT NOT NULL, c INTEGER, PRIMARY KEY (a, b));
      CREATE INDEX t_b ON t (b);
      CREATE TABLE w (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b)) WITHOUT ROWID;
      CREATE INDEX w_b ON w (b);
    `);
    const counter = WriteCounter.install(db);
    const writes = (sql: string) => {
      db.exec(sql);
      return sumWrites(counter.take());
    };
    // 行 ID の表: 表・主キーの索引・t_b の 3 本の木
    expect(writes(`INSERT INTO t VALUES ('x','y',1),('x','z',1)`)).toBe(6);
    expect(writes(`INSERT OR IGNORE INTO t VALUES ('x','y',1)`)).toBe(0);
    expect(writes(`UPDATE t SET c = 2 WHERE a = 'x'`)).toBe(2);
    expect(writes(`UPDATE t SET b = b || '1' WHERE a = 'x'`)).toBe(6);
    expect(writes(`DELETE FROM t WHERE a = 'x'`)).toBe(2);
    // 行 ID なしの表: 主キーの木が表そのもの。w_b と 2 本
    expect(writes(`INSERT INTO w VALUES ('x','y'),('x','z')`)).toBe(4);
    expect(writes(`DELETE FROM w`)).toBe(2);
  });

  it("表ごとに分けて数え、数え直す", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE a (x INTEGER PRIMARY KEY); CREATE TABLE b (y TEXT)`);
    const counter = WriteCounter.install(db);
    db.exec(`INSERT INTO a VALUES (1), (2); INSERT INTO b VALUES ('q')`);
    expect(Object.fromEntries(counter.take())).toEqual({ a: 2, b: 1 });
    expect(counter.take().size).toBe(0);
    expect(
      sumWrites(
        new Map([
          ["a", 2],
          ["gc_state", 5],
        ]),
        ["gc_state"]
      )
    ).toBe(2);
  });
});

describe("measureCapacity", () => {
  it("どの木のページと空きページを足すと、ファイルのページ数になる", () => {
    const db = migratedDatabase();
    db.exec(`
      WITH RECURSIVE n(value) AS (
        SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 3000)
      INSERT INTO gist_revisions (gist_id, revision, created_at)
      SELECT printf('%032d', value % 50), printf('%040d', value), value FROM n;
      DELETE FROM gist_revisions WHERE created_at % 3 = 0;
    `);
    const all = (
      db
        .prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`)
        .all() as { name: string }[]
    ).map((row) => row.name);
    const capacity = measureCapacity(db, all);
    const pages = capacity.tables.reduce((sum, table) => sum + table.pages, 0);
    // sqlite_schema そのものの木は sqlite_schema に載らないので、dbstat から足す
    const schemaPages = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM dbstat WHERE name = 'sqlite_schema'`
        )
        .get() as { n: number }
    ).n;
    expect(capacity.freePages).toBeGreaterThan(0);
    expect(pages + schemaPages + capacity.freePages).toBe(capacity.pageCount);

    const revisions = measureCapacity(db).tables[0];
    expect(revisions?.table).toBe("gist_revisions");
    expect(revisions?.rows).toBe(2000);
    expect([...(revisions?.parts.keys() ?? [])].sort()).toEqual([
      "gist_revisions",
      "gist_revisions_order",
      "sqlite_autoindex_gist_revisions_1",
    ]);
    expect(revisions?.bytes).toBe((revisions?.pages ?? 0) * capacity.pageSize);
  });
});

describe("assetSets", () => {
  const diff = (a: readonly string[], b: readonly string[]) =>
    a.filter((digest) => !b.includes(digest)).length;

  it("再利用は全版で同じ集合", () => {
    const sets = assetSets(0, { assets: 2, pattern: "reuse", versions: 6 });
    expect(new Set(sets.map((set) => set.join())).size).toBe(1);
  });

  it("差し替えて戻すは 5 版ごとに 1 点だけ違う 2 つの集合を行き来する", () => {
    const sets = assetSets(0, {
      assets: 10,
      pattern: "swap-back",
      versions: 20,
    });
    const [a, b] = [sets[0] ?? [], sets[5] ?? []];
    expect(diff(a, b)).toBe(1);
    expect(
      sets.map((set) => (set.join() === a.join() ? "A" : "B")).join("")
    ).toBe("AAAAABBBBBAAAAABBBBB");
  });

  it("毎版差し替えは、どの版も直前の版と 1 点だけ違う", () => {
    const sets = assetSets(0, { assets: 10, pattern: "replace", versions: 30 });
    for (let index = 1; index < sets.length; index += 1) {
      expect(sets[index]).toHaveLength(10);
      expect(diff(sets[index] ?? [], sets[index - 1] ?? [])).toBe(1);
    }
  });

  it("素材 0 点は空の集合", () => {
    expect(
      assetSets(0, { assets: 0, pattern: "replace", versions: 3 })
    ).toEqual([[], [], []]);
  });
});

/** 版ごとに引ける素材 (持ち主を 1 回引く — ADR 0145)。 */
function resolvedRefs(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT v.revision, group_concat(r.sha256, ',' ORDER BY r.sha256) AS digests
         FROM gist_revisions v
         LEFT JOIN blob_refs r
           ON r.gist_id = v.gist_id
          AND r.revision = COALESCE(v.refs_revision, v.revision)
        GROUP BY v.gist_id, v.revision`
    )
    .all() as { revision: string; digests: string | null }[];
  return new Map(rows.map((row) => [row.revision, row.digests ?? ""]));
}

/** 素材集合の共有の形で、版ごとに引ける素材。 */
function resolvedSets(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT v.revision, group_concat(m.sha256, ',' ORDER BY m.sha256) AS digests
         FROM gist_revisions v
         LEFT JOIN blob_set_members m ON m.set_id = v.set_id
        GROUP BY v.gist_id, v.revision`
    )
    .all() as { revision: string; digests: string | null }[];
  return new Map(rows.map((row) => [row.revision, row.digests ?? ""]));
}

/** 組の保存の並びから、版ごとに引けるべき素材。 */
function expectedRefs(target: Scenario): Map<string, string> {
  const map = new Map<string, string>();
  for (let sketch = 0; sketch < target.sketches; sketch += 1) {
    assetSets(sketch, target).forEach((set, index) => {
      map.set(revisionOf(sketch, index + 1), [...set].sort().join(","));
    });
  }
  return map;
}

describe("本体のコードを流す", () => {
  // ADR 0145「2 段目の実測」: 直前に版がある作品の、保存 1 回の書き込み (索引込み)。
  it.each([
    [0, "reuse", 3],
    [2, "reuse", 3],
    [2, "replace", 11],
    [10, "reuse", 3],
    [10, "replace", 35],
  ] as const)(
    "保存 1 回の書き込みが ADR 0145 の実測と同じ (素材 %i・%s → %i)",
    async (assets, pattern, writes) => {
      const { result, db } = await runCodeShape(
        code,
        scenario(assets, pattern),
        "current"
      );
      db.close();
      expect(result.steadySaveWrites).toBe(writes);
    },
    SLOW
  );

  it(
    "最初の保存は、版・参照・Gist の素材の行を書く (素材 2 点 → 3 + 2 × 3 + 2 × 2)",
    async () => {
      const { result, db } = await runCodeShape(
        code,
        scenario(2, "reuse"),
        "current"
      );
      db.close();
      expect(result.firstSaveWrites).toBe(13);
    },
    SLOW
  );

  // ADR 0145「予算」: 50 作品から 18 版ずつ、900 版を片付ける batch の書き込み。全版で共用した
  // 台帳は 950、共用しない台帳は 950 + 素材 × 900。
  it.each([
    [0, "reuse", 950],
    [10, "reuse", 950],
    [2, "replace", 2750],
    [10, "replace", 9950],
  ] as const)(
    "片付けの書き込みが ADR 0145 の実測と同じ (素材 %i・%s → %i)",
    async (assets, pattern, writes) => {
      const { result, db } = await runCodeShape(
        code,
        scenario(assets, pattern, {
          sketches: 50,
          versions: code.retention + 18,
        }),
        "current"
      );
      db.close();
      expect(result.removed).toBe(900);
      expect(result.retainWrites).toBe(writes);
    },
    SLOW
  );

  it(
    "行 ID なしでも本体のコードがそのまま動き、どの版も同じ素材を引ける",
    async () => {
      const target = scenario(10, "swap-back", {
        versions: code.retention + 20,
        days: 4,
        pinned: true,
      });
      const current = await runCodeShape(code, target, "current");
      const withoutRowid = await runCodeShape(code, target, "without-rowid");
      expect(keptRevisions(withoutRowid.db)).toBe(keptRevisions(current.db));
      const expected = expectedRefs(target);
      for (const db of [current.db, withoutRowid.db]) {
        const refs = resolvedRefs(db);
        expect(refs.size).toBe(target.sketches * (code.retention + 1));
        for (const [revision, digests] of refs) {
          expect(digests).toBe(expected.get(revision));
        }
        db.close();
      }
      // 固定版 (10 版目) は N 版の外でも残る
      expect(withoutRowid.result.retained.tables[0]?.rows).toBe(
        target.sketches * (code.retention + 1)
      );
    },
    SLOW
  );

  it(
    "素材集合の共有の試作は、本体と同じ版を残し、どの版も同じ素材を引ける",
    async () => {
      const target = scenario(2, "swap-back", {
        versions: code.retention + 20,
        days: 4,
        pinned: true,
      });
      const current = await runCodeShape(code, target, "current");
      const sets = await runSetShape(target, code.retention);
      expect(keptRevisions(sets.db)).toBe(keptRevisions(current.db));
      const expected = expectedRefs(target);
      for (const [revision, digests] of resolvedSets(sets.db)) {
        expect(digests).toBe(expected.get(revision));
      }
      // 2 つの集合を行き来するので、作品ごとに集合は 2 つ
      expect(sets.result.retained.tables[1]).toMatchObject({
        table: "blob_sets",
        rows: target.sketches * 2,
      });
      current.db.close();
      sets.db.close();
    },
    SLOW
  );

  it(
    "キー短縮のコピーは、台帳の行をすべて持つ",
    async () => {
      const { db } = await runCodeShape(
        code,
        scenario(2, "replace"),
        "current"
      );
      db.exec(`ATTACH DATABASE ':memory:' AS short_keys`);
      copyAsShortKeys(db, "short_keys");
      const short = measureCapacity(db, SHORT_KEY_TABLES, "short_keys");
      const current = measureCapacity(db);
      for (const table of LEDGER_TABLES) {
        const rows = (capacity: typeof short) =>
          capacity.tables.find((entry) => entry.table === table)?.rows;
        expect(rows(short)).toBe(rows(current));
      }
      expect(short.tables.find((entry) => entry.table === "gists")?.rows).toBe(
        3
      );
      db.close();
    },
    SLOW
  );

  it(
    "行 ID なしへ移して戻しても、台帳の中身は変わらない",
    async () => {
      const { db } = await runCodeShape(
        code,
        scenario(2, "swap-back"),
        "current"
      );
      const dump = () =>
        LEDGER_TABLES.map((table) =>
          db
            .prepare(`SELECT * FROM ${table}`)
            .all()
            .map((row) => JSON.stringify(row))
            .sort()
        );
      // 2 表を名前で挙げるトリガー (0065 の sketches_edit_session_seal) も同じ定義で残る
      const schema = () =>
        db
          .prepare(
            `SELECT type, name, sql FROM sqlite_schema
              WHERE type IN ('trigger', 'view') ORDER BY name`
          )
          .all();
      const triggers = schema();
      expect(JSON.stringify(triggers)).toContain("gist_revisions");
      const before = dump();
      const migration = measureMigration(db, withoutRowidMigration(db));
      expect(schema()).toEqual(triggers);
      const withoutRowid = (name: string) =>
        (
          db
            .prepare(`SELECT wr FROM pragma_table_list WHERE name = ?`)
            .get(name) as {
            wr: number;
          }
        ).wr;
      expect(withoutRowid("gist_revisions")).toBe(1);
      expect(withoutRowid("blob_refs")).toBe(1);
      expect(dump()).toEqual(before);
      // 写す行は 2 表の行の和 (行 ID なしの表に、索引を作る前に入れる)
      const rows = 3 * 12 + measureCapacity(db).tables[1]!.rows;
      expect(migration.copyWrites).toBe(rows);
      expect(migration.indexRows).toBe(rows);
      expect(migration.peakPages).toBeGreaterThanOrEqual(migration.beforePages);

      const rollback = measureMigration(db, withoutRowidRollback(db));
      expect(withoutRowid("gist_revisions")).toBe(0);
      expect(dump()).toEqual(before);
      expect(schema()).toEqual(triggers);
      // 行 ID の表には主キーの索引があるので、写す行 1 つにつき 2
      expect(rollback.copyWrites).toBe(rows * 2);
      db.close();
    },
    SLOW
  );

  it(
    "組をすべての形で測り、形どうしの残す版を突き合わせる",
    async () => {
      const result = await runScenario(
        code,
        scenario(2, "reuse", { versions: code.retention + 20, pinned: true })
      );
      expect(result.shapes.map((shape) => shape.shape)).toEqual([
        "current",
        "without-rowid",
        "short-keys",
        "sets",
      ]);
      // N 版の外の 20 版のうち、固定版 (10 版目) を除く 19 版
      for (const shape of result.shapes) expect(shape.removed).toBe(3 * 19);
    },
    SLOW
  );
});
