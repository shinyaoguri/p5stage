/**
 * D1 の版・素材参照台帳の容量と書き込み行数を、手元の SQLite で再現する部品 (#798 / ADR 0157)。
 * 走らせるのは `scripts/measure-d1.ts` (`npm run measure:d1`)。
 *
 * - **台帳**: `gist_revisions`・`blob_refs`・`gist_blobs`・`gist_save_months` とその索引。容量はこの
 *   4 表だけを数える (作品・閲覧・検索の表は数えない)
 * - **書くのは本物のコード**: 現行の形 (`current`) と、2 表を行 ID なしに組み直した形 (`without-rowid`)
 *   には、本体の `recordRevision` (保存) と `retainRevisions` (古い版の片付け) をそのまま流す。
 *   本体の読み込みは `loadLedgerCode` (Vite のモジュールランナー) が受け持つ
 * - **試作の形**: キー短縮 (`short-keys`) と素材集合の共有 (`sets`) は本体のコードが無い。
 *   キー短縮は現行の台帳を短いキーの表へコピーして数える。素材集合の共有は同じ保存の並びと同じ規則の
 *   片付けを、この部品の SQL で流す。どの形も、片付けの後に残った版が現行と同じかを突き合わせる
 *
 * 書き込み行数は D1 の `meta.rows_written` の数え方に合わせて、表ごとに一時トリガーで数える
 * (`WriteCounter`)。挿入は 1 行につき表と索引の木の数 (行 ID なしの表は主キーが表そのもの)、
 * 削除は 1 行につき 1、更新は 1 と、更新した列を含む索引の数。手元の workerd の D1 で確かめた規則で、
 * ADR 0145 の実測 (保存 1 回で 3・9・33 行など) と同じ値になることをテストが見る。
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

/** リポジトリのルート。 */
export const ROOT = fileURLToPath(new URL("..", import.meta.url));

const MIGRATIONS = new URL("../apps/web/migrations/", import.meta.url);

/** 容量を数える台帳の表。 */
export const LEDGER_TABLES = [
  "gist_revisions",
  "blob_refs",
  "gist_blobs",
  "gist_save_months",
] as const;

/** 片付けの続きの位置。台帳ではないので、片付けの書き込み行数に数えない。 */
const STATE_TABLE = "gc_state";

const HOUR = 3_600_000;
/** 最初の保存の時刻 (2026-01-05 00:00 UTC)。片付ける版が東京の暦で同じ月に収まる。 */
const BASE_TIME = Date.UTC(2026, 0, 5);
/** 片付けを走らせる時刻。 */
const RETAIN_AT = Date.UTC(2026, 6, 1);

/* ------------------------------------------------------------------ */
/* D1 の形                                                              */
/* ------------------------------------------------------------------ */

/** 本体の台帳のコード。`loadLedgerCode` が本物を読み、テストもそれを使う。 */
export interface LedgerCode {
  /** 作品ごとに残す版の数 (`REVISION_RETENTION`)。 */
  readonly retention: number;
  recordRevision(
    db: unknown,
    gistId: string,
    revision: string,
    digests: readonly string[],
    now: number
  ): Promise<void>;
  retainRevisions(
    db: unknown,
    bucket: unknown,
    now: number,
    options: {
      readonly limits: {
        readonly queryBudget: number;
        readonly pageSize: number;
        readonly revisionLimit: number;
        readonly timeBudgetMs: number;
      };
    }
  ): Promise<{
    readonly removed: number;
    readonly wrapped: boolean;
    readonly error?: string;
  }>;
}

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

/**
 * Node 同梱の SQLite を D1 の形で見せる (`apps/web/test/helpers/sqlite-d1.ts` と同じやり方)。
 * batch は 1 つのトランザクション。
 */
export function asD1(sqlite: DatabaseSync): unknown {
  const execute = ({ sql, args }: Statement) => {
    const prepared = sqlite.prepare(sql);
    if (prepared.columns().length > 0) {
      return { results: prepared.all(...args), meta: { changes: 0 } };
    }
    const info = prepared.run(...args);
    return { results: [], meta: { changes: Number(info.changes) } };
  };
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: async () => execute({ sql, args }),
    run: async () => execute({ sql, args }),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: Statement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(execute);
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** 実際のマイグレーションをすべて当てた、空の DB。 */
export function migratedDatabase(): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS).sort()) {
    if (!name.endsWith(".sql")) continue;
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  return sqlite;
}

/* ------------------------------------------------------------------ */
/* 書き込み行数                                                          */
/* ------------------------------------------------------------------ */

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * 表ごとの書き込み行数を、D1 の `rows_written` の規則で数える一時トリガー。
 *
 * 部分索引も条件によらず数える (台帳の表には無い。数えすぎる側に倒す)。
 */
export class WriteCounter {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** `schema` の表すべてに数えるトリガーを張る。表を作り直したら張り直す。 */
  static install(db: DatabaseSync, schema = "main"): WriteCounter {
    db.exec(
      `CREATE TABLE IF NOT EXISTS temp.d1_writes (
         tbl TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT`
    );
    const counter = new WriteCounter(db);
    counter.attach(schema);
    return counter;
  }

  /** `schema` の表に数えるトリガーを張り直す (前のトリガーは消す)。 */
  attach(schema = "main"): void {
    const stale = this.db
      .prepare(
        `SELECT name FROM temp.sqlite_master
          WHERE type = 'trigger' AND name LIKE 'd1w\\_%' ESCAPE '\\'`
      )
      .all() as { name: string }[];
    for (const { name } of stale) {
      this.db.exec(`DROP TRIGGER temp.${quote(name)}`);
    }
    const tables = this.db
      .prepare(
        `SELECT name, wr FROM pragma_table_list
          WHERE schema = ? AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
            AND name NOT LIKE 'sketch\\_search\\_%' ESCAPE '\\'`
      )
      .all(schema) as { name: string; wr: number }[];
    let serial = 0;
    for (const { name, wr } of tables) {
      const indexes = (
        this.db
          .prepare(`SELECT name, origin FROM pragma_index_list(?, ?)`)
          .all(name, schema) as { name: string; origin: string }[]
      ).filter((index) => !(wr === 1 && index.origin === "pk"));
      const add = (n: number) =>
        `INSERT INTO temp.d1_writes (tbl, n) VALUES ('${name}', ${n})
           ON CONFLICT (tbl) DO UPDATE SET n = n + excluded.n;`;
      const target = `${quote(schema)}.${quote(name)}`;
      const trigger = (event: string, n: number) => {
        serial += 1;
        this.db.exec(
          `CREATE TEMP TRIGGER "d1w_${serial}" AFTER ${event} ON ${target}
           BEGIN ${add(n)} END`
        );
      };
      trigger("INSERT", 1 + indexes.length);
      trigger("DELETE", 1);
      trigger("UPDATE", 1);
      for (const index of indexes) {
        const columns = (
          this.db
            .prepare(`SELECT name FROM pragma_index_info(?, ?)`)
            .all(index.name, schema) as { name: string | null }[]
        )
          .map((column) => column.name)
          .filter((column): column is string => column !== null);
        if (columns.length > 0) {
          trigger(`UPDATE OF ${columns.map(quote).join(", ")}`, 1);
        }
      }
    }
  }

  /** ここまでの行数を表ごとに返し、数え直す。 */
  take(): Map<string, number> {
    const rows = this.db.prepare(`SELECT tbl, n FROM temp.d1_writes`).all() as {
      tbl: string;
      n: number;
    }[];
    this.db.exec(`DELETE FROM temp.d1_writes`);
    return new Map(rows.map((row) => [row.tbl, row.n]));
  }
}

/** 表ごとの行数の和。`exclude` の表は数えない。 */
export function sumWrites(
  writes: ReadonlyMap<string, number>,
  exclude: readonly string[] = []
): number {
  let total = 0;
  for (const [table, n] of writes) {
    if (!exclude.includes(table)) total += n;
  }
  return total;
}

/* ------------------------------------------------------------------ */
/* 容量                                                                 */
/* ------------------------------------------------------------------ */

/** 表 1 つの容量。索引はその表に含めて数え、内訳を持つ。 */
export interface TableSize {
  readonly table: string;
  readonly rows: number;
  /** 表と索引のページ数の和。 */
  readonly pages: number;
  readonly bytes: number;
  /** 表そのもの (行 ID なしなら主キーの木) と各索引のページ数。 */
  readonly parts: ReadonlyMap<string, number>;
}

/** DB 全体の容量。 */
export interface Capacity {
  readonly pageSize: number;
  /** ファイルのページ数 (空きページを含む)。 */
  readonly pageCount: number;
  /** 空きページ (消した行の跡。VACUUM するまでファイルは縮まない)。 */
  readonly freePages: number;
  readonly tables: readonly TableSize[];
}

/** `schema` の `tables` の容量を `dbstat` で数える。 */
export function measureCapacity(
  db: DatabaseSync,
  tables: readonly string[] = LEDGER_TABLES,
  schema = "main"
): Capacity {
  const pragma = (name: string) =>
    Number(
      (
        db.prepare(`PRAGMA ${quote(schema)}.${name}`).get() as Record<
          string,
          number
        >
      )[name]
    );
  const pageSize = pragma("page_size");
  const owners = db
    .prepare(
      `SELECT name, tbl_name FROM ${quote(schema)}.sqlite_schema
        WHERE type IN ('table', 'index')`
    )
    .all() as { name: string; tbl_name: string }[];
  const pages = db
    .prepare(
      `SELECT name, COUNT(*) AS pages FROM dbstat(?)
        GROUP BY name`
    )
    .all(schema) as { name: string; pages: number }[];
  const pagesOf = new Map(pages.map((row) => [row.name, row.pages]));
  return {
    pageSize,
    pageCount: pragma("page_count"),
    freePages: pragma("freelist_count"),
    tables: tables.map((table) => {
      const parts = new Map(
        owners
          .filter((owner) => owner.tbl_name === table)
          .map((owner) => [owner.name, pagesOf.get(owner.name) ?? 0])
      );
      const total = [...parts.values()].reduce((sum, n) => sum + n, 0);
      const rows = Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM ${quote(schema)}.${quote(table)}`
            )
            .get() as { n: number }
        ).n
      );
      return { table, rows, pages: total, bytes: total * pageSize, parts };
    }),
  };
}

/** 台帳の表の容量の和 (バイト)。 */
export const ledgerBytes = (capacity: Capacity) =>
  capacity.tables.reduce((sum, table) => sum + table.bytes, 0);

/* ------------------------------------------------------------------ */
/* 保存の並び                                                            */
/* ------------------------------------------------------------------ */

/** 素材の組み合わせの変わり方。 */
export type Pattern =
  /** 同じ素材集合を使い続ける (コードだけを直す)。 */
  | "reuse"
  /** 5 版ごとに 1 点を差し替え、次の 5 版で元に戻す (前に使った集合の再利用)。 */
  | "swap-back"
  /** 毎版 1 点を新しい素材に差し替える (いちばん重い)。 */
  | "replace";

export interface Scenario {
  /** 作品の素材の数。 */
  readonly assets: number;
  readonly pattern: Pattern;
  /**
   * 固定版あり: 作品の顔 (`published_revision`) を 10 版目に止めておく。片付けの N 版の外でも
   * 残り、その素材の参照も残る。なし: 顔は最新の版。
   */
  readonly pinned: boolean;
  /** 作品の数。 */
  readonly sketches: number;
  /** 1 作品が保存する版の数。 */
  readonly versions: number;
  /**
   * 保存を何日に分けるか。日の終わりごとに片付けを回す (本番の日次 Cron と同じく、保存と
   * 片付けが交互に来る。消した行の跡に次の日の行が入るので、ページの埋まり方が実際に近づく)。
   */
  readonly days: number;
}

/** 計測の大きさ。 */
export type ScenarioSize = Pick<Scenario, "sketches" | "versions" | "days">;

export const PATTERN_LABELS: Record<Pattern, string> = {
  reuse: "再利用",
  "swap-back": "差し替えて戻す",
  replace: "毎版差し替え",
};

export function scenarioLabel(scenario: Scenario): string {
  const pattern =
    scenario.assets === 0 ? "—" : PATTERN_LABELS[scenario.pattern];
  return `素材 ${scenario.assets}・${pattern}・固定版${scenario.pinned ? "あり" : "なし"}`;
}

/** 計測の組。素材 0 点は変わり方を持たないので 1 つ。 */
export function scenarioMatrix(size: ScenarioSize): Scenario[] {
  const list: Scenario[] = [];
  for (const pinned of [false, true]) {
    list.push({ assets: 0, pattern: "reuse", pinned, ...size });
    for (const assets of [2, 10]) {
      for (const pattern of ["reuse", "swap-back", "replace"] as const) {
        list.push({ assets, pattern, pinned, ...size });
      }
    }
  }
  return list;
}

const hex = (label: string, length: number) =>
  createHash("sha256").update(label).digest("hex").slice(0, length);

/** Gist の ID (32 桁の 16 進)。 */
export const gistIdOf = (sketch: number) => hex(`gist:${sketch}`, 32);
/** 版の SHA (40 桁の 16 進)。 */
export const revisionOf = (sketch: number, version: number) =>
  hex(`revision:${sketch}:${version}`, 40);
/** 素材の sha256 (64 桁の 16 進)。 */
const assetOf = (label: string) => hex(`asset:${label}`, 64);
/** 作品の ID。 */
const sketchIdOf = (sketch: number) => `s${String(sketch).padStart(6, "0")}`;
/** 版を保存した時刻。作品の間で交互に保存する (木のページの埋まり方を実際に近づける)。 */
export const savedAt = (sketch: number, version: number) =>
  BASE_TIME + version * HOUR + sketch;
/** 固定版ありのときの作品の顔 (N 版の外に出る古い版)。 */
export const PINNED_VERSION = 10;

/** 1 作品の版ごとの素材の組み合わせ (1 版目から)。 */
export function assetSets(
  sketch: number,
  scenario: Pick<Scenario, "assets" | "pattern" | "versions">
): string[][] {
  const { assets, pattern, versions } = scenario;
  const base = Array.from({ length: assets }, (_, slot) =>
    assetOf(`${sketch}:${slot}`)
  );
  const swapped = [assetOf(`${sketch}:swap`), ...base.slice(1)];
  const current = [...base];
  const sets: string[][] = [];
  for (let version = 1; version <= versions; version += 1) {
    if (assets === 0) {
      sets.push([]);
    } else if (pattern === "reuse") {
      sets.push([...base]);
    } else if (pattern === "swap-back") {
      sets.push(Math.floor((version - 1) / 5) % 2 === 0 ? [...base] : swapped);
    } else {
      if (version > 1) {
        current[version % assets] = assetOf(`${sketch}:v${version}`);
      }
      sets.push([...current]);
    }
  }
  return sets;
}

/* ------------------------------------------------------------------ */
/* 形                                                                   */
/* ------------------------------------------------------------------ */

/** 行 ID なしに組み直す表。 */
const REBUILT_TABLES = ["gist_revisions", "blob_refs"] as const;

/**
 * `gist_revisions`・`blob_refs` を作り直すマイグレーションの文 (`withoutRowid` が真なら行 ID なしへ、
 * 偽なら今の行 ID の表へ戻す)。列・主キー・索引は今と同じなので、本体のコードはどちらでもそのまま動く。
 * 行 ID の表は主キーの索引 (`sqlite_autoindex_*`) を表と別の木に持つが、行 ID なしなら主キーの木が
 * 表そのものになる。
 *
 * SQLite の手順どおり、新しい表へコピーしてから古い表を消し、名前を付け替える。**2 表を名前で挙げる
 * トリガーやビューがあると、付け替えの時に古い表が無くて失敗する** (マイグレーション 0065 の
 * `sketches_edit_session_seal` は `gist_revisions` を読む)。そこで、それらを先に落として最後に同じ定義で
 * 作り直す。`db` はその定義を読むためだけに使う。
 */
function rebuildSteps(db: DatabaseSync, withoutRowid: boolean): string[] {
  const dependents = (
    db
      .prepare(
        `SELECT type, name, sql FROM main.sqlite_schema
          WHERE type IN ('trigger', 'view') AND sql IS NOT NULL`
      )
      .all() as { type: string; name: string; sql: string }[]
  ).filter((row) =>
    REBUILT_TABLES.some((table) => new RegExp(`\\b${table}\\b`).test(row.sql))
  );
  const options = withoutRowid ? "STRICT, WITHOUT ROWID" : "STRICT";
  const next = withoutRowid ? "next" : "prev";
  return [
    ...dependents.map(
      (row) => `DROP ${row.type.toUpperCase()} ${quote(row.name)}`
    ),
    `CREATE TABLE gist_revisions_${next} (
       gist_id TEXT NOT NULL,
       revision TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       refs_revision TEXT,
       PRIMARY KEY (gist_id, revision)
     ) ${options}`,
    `INSERT INTO gist_revisions_${next} (gist_id, revision, created_at, refs_revision)
     SELECT gist_id, revision, created_at, refs_revision FROM gist_revisions`,
    `CREATE TABLE blob_refs_${next} (
       gist_id TEXT NOT NULL,
       revision TEXT NOT NULL,
       sha256 TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       PRIMARY KEY (gist_id, revision, sha256)
     ) ${options}`,
    `INSERT INTO blob_refs_${next} (gist_id, revision, sha256, created_at)
     SELECT gist_id, revision, sha256, created_at FROM blob_refs`,
    `DROP TABLE gist_revisions`,
    `ALTER TABLE gist_revisions_${next} RENAME TO gist_revisions`,
    `CREATE INDEX gist_revisions_order
       ON gist_revisions (gist_id, created_at DESC, revision DESC)`,
    `DROP TABLE blob_refs`,
    `ALTER TABLE blob_refs_${next} RENAME TO blob_refs`,
    `CREATE INDEX blob_refs_by_blob ON blob_refs (sha256)`,
    ...dependents.map((row) => row.sql),
  ];
}

/** 今の形から行 ID なしへ移すマイグレーションの文。 */
export const withoutRowidMigration = (db: DatabaseSync) =>
  rebuildSteps(db, true);

/** 行 ID なしから今の形へ戻す (切り戻し) マイグレーションの文。 */
export const withoutRowidRollback = (db: DatabaseSync) =>
  rebuildSteps(db, false);

/**
 * キー短縮の試作。`schema` (別に ATTACH した DB) に、今の台帳と同じ中身を短いキーで写す。
 *
 * - Gist の ID (32 桁の文字列) は整数の代理キー (`gists`) に置き換える
 * - 版の SHA と素材の sha256 は 16 進の文字列 (40・64 バイト) をバイト列 (20・32 バイト) にする
 * - `blob_refs.created_at` は読む所が無いので落とす。どの表も行 ID なし
 *
 * 本体のコードはこの形では動かない (どの問い合わせもキーの型が変わる)。容量の比較だけに使う。
 */
export function copyAsShortKeys(db: DatabaseSync, schema: string): void {
  const s = quote(schema);
  db.exec(`
    CREATE TABLE ${s}.gists (
      gist_key INTEGER PRIMARY KEY,
      gist_id TEXT NOT NULL UNIQUE
    ) STRICT;
    INSERT INTO ${s}.gists (gist_id)
      SELECT gist_id FROM main.gist_revisions
      UNION SELECT gist_id FROM main.blob_refs
      UNION SELECT gist_id FROM main.gist_blobs
      UNION SELECT gist_id FROM main.gist_save_months;
    CREATE TABLE ${s}.gist_revisions (
      gist_key INTEGER NOT NULL,
      revision BLOB NOT NULL,
      created_at INTEGER NOT NULL,
      refs_revision BLOB,
      PRIMARY KEY (gist_key, revision)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO ${s}.gist_revisions
      SELECT g.gist_key, unhex(r.revision), r.created_at, unhex(r.refs_revision)
        FROM main.gist_revisions r JOIN ${s}.gists g USING (gist_id);
    CREATE INDEX ${s}.gist_revisions_order
      ON gist_revisions (gist_key, created_at DESC, revision DESC);
    CREATE TABLE ${s}.blob_refs (
      gist_key INTEGER NOT NULL,
      revision BLOB NOT NULL,
      sha256 BLOB NOT NULL,
      PRIMARY KEY (gist_key, revision, sha256)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO ${s}.blob_refs
      SELECT g.gist_key, unhex(r.revision), unhex(r.sha256)
        FROM main.blob_refs r JOIN ${s}.gists g USING (gist_id);
    CREATE INDEX ${s}.blob_refs_by_blob ON blob_refs (sha256);
    CREATE TABLE ${s}.gist_blobs (
      gist_key INTEGER NOT NULL,
      sha256 BLOB NOT NULL,
      PRIMARY KEY (gist_key, sha256)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO ${s}.gist_blobs
      SELECT g.gist_key, unhex(b.sha256)
        FROM main.gist_blobs b JOIN ${s}.gists g USING (gist_id);
    CREATE INDEX ${s}.gist_blobs_by_blob ON gist_blobs (sha256);
    CREATE TABLE ${s}.gist_save_months (
      gist_key INTEGER NOT NULL,
      month TEXT NOT NULL,
      last_saved_at INTEGER NOT NULL,
      PRIMARY KEY (gist_key, month)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO ${s}.gist_save_months
      SELECT g.gist_key, m.month, m.last_saved_at
        FROM main.gist_save_months m JOIN ${s}.gists g USING (gist_id);
  `);
}

/** キー短縮の形で容量を数える表 (代理キーの表を含む)。 */
export const SHORT_KEY_TABLES = [...LEDGER_TABLES, "gists"] as const;

/**
 * 素材集合の共有の試作。同じ Gist の中で sha256 の集合が等しい版は、直前かどうかによらず
 * 1 つの集合 (`blob_sets`) を指す。集合は sha256 を並べたハッシュ (`digest`) で引く。
 * 版の台帳は `refs_revision` の代わりに `set_id` を持つ。`gist_blobs`・`gist_save_months` は今と同じ。
 */
export const SET_SCHEMA = `
  CREATE TABLE gist_revisions (
    gist_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    set_id INTEGER,
    PRIMARY KEY (gist_id, revision)
  ) STRICT;
  CREATE INDEX gist_revisions_order
    ON gist_revisions (gist_id, created_at DESC, revision DESC);
  CREATE TABLE blob_sets (
    set_id INTEGER PRIMARY KEY,
    gist_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    UNIQUE (gist_id, digest)
  ) STRICT;
  CREATE TABLE blob_set_members (
    set_id INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (set_id, sha256)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX blob_set_members_by_blob ON blob_set_members (sha256);
  CREATE TABLE gist_blobs (
    gist_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (gist_id, sha256)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX gist_blobs_by_blob ON gist_blobs (sha256);
  CREATE TABLE gist_save_months (
    gist_id TEXT NOT NULL,
    month TEXT NOT NULL,
    last_saved_at INTEGER NOT NULL,
    PRIMARY KEY (gist_id, month)
  ) STRICT, WITHOUT ROWID;
`;

/** 素材集合の共有の形で容量を数える表。 */
export const SET_TABLES = [
  "gist_revisions",
  "blob_sets",
  "blob_set_members",
  "gist_blobs",
  "gist_save_months",
] as const;

/** 素材集合の共有の保存 1 回 (この形の `recordRevision` に当たる 1 batch)。 */
export function recordWithSets(
  db: DatabaseSync,
  gistId: string,
  revision: string,
  digests: readonly string[],
  now: number
): void {
  if (digests.length === 0) {
    db.prepare(
      `INSERT OR IGNORE INTO gist_revisions (gist_id, revision, created_at)
       VALUES (?, ?, ?)`
    ).run(gistId, revision, now);
    return;
  }
  const sorted = [...new Set(digests)].sort();
  const digest = hex(sorted.join(","), 64);
  const list = JSON.stringify(sorted);
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT OR IGNORE INTO blob_sets (gist_id, digest) VALUES (?, ?)`
    ).run(gistId, digest);
    db.prepare(
      `INSERT OR IGNORE INTO blob_set_members (set_id, sha256)
       SELECT s.set_id, j.value FROM blob_sets s, json_each(?3) AS j
        WHERE s.gist_id = ?1 AND s.digest = ?2`
    ).run(gistId, digest, list);
    db.prepare(
      `INSERT OR IGNORE INTO gist_revisions (gist_id, revision, created_at, set_id)
       SELECT ?1, ?2, ?3, set_id FROM blob_sets WHERE gist_id = ?1 AND digest = ?4`
    ).run(gistId, revision, now, digest);
    db.prepare(
      `INSERT OR IGNORE INTO gist_blobs (gist_id, sha256)
       SELECT ?1, value FROM json_each(?2)`
    ).run(gistId, list);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * 素材集合の共有の片付け (この形の `retainRevisions` に当たる)。残す版は本体と同じ規則 —
 * Gist ごとに新しい方から `retention` 版 (並びは時刻、同じ時刻は SHA) と、止めた版 (`pinned`)。
 * その外の版を消し、どの版も指さなくなった集合を消す。消す版の素材は保存のときに `gist_blobs` へ
 * 書いてあるので写さない。年表の印 (`gist_save_months`) は今と同じく、消す版の月ごとに書く。
 */
export function retainWithSets(
  db: DatabaseSync,
  retention: number,
  pinned: readonly (readonly [string, string])[]
): void {
  db.exec("BEGIN");
  try {
    db.exec(
      `CREATE TEMP TABLE pinned (gist_id TEXT, revision TEXT, PRIMARY KEY (gist_id, revision))`
    );
    const insert = db.prepare(
      `INSERT OR IGNORE INTO temp.pinned VALUES (?, ?)`
    );
    for (const [gistId, revision] of pinned) insert.run(gistId, revision);
    db.prepare(
      `CREATE TEMP TABLE expired AS
       SELECT gist_id, revision, created_at FROM (
         SELECT gist_id, revision, created_at,
                ROW_NUMBER() OVER (PARTITION BY gist_id
                                   ORDER BY created_at DESC, revision DESC) AS n
           FROM gist_revisions) AS r
        WHERE n > ?
          AND NOT EXISTS (SELECT 1 FROM temp.pinned p
                           WHERE p.gist_id = r.gist_id AND p.revision = r.revision)`
    ).run(retention);
    db.exec(`
      INSERT INTO gist_save_months (gist_id, month, last_saved_at)
      SELECT gist_id,
             strftime('%Y-%m', created_at / 1000, 'unixepoch', '+9 hours'),
             MAX(created_at)
        FROM temp.expired
       GROUP BY 1, 2
      ON CONFLICT (gist_id, month) DO UPDATE
        SET last_saved_at = MAX(last_saved_at, excluded.last_saved_at);
      DELETE FROM gist_revisions
       WHERE (gist_id, revision) IN (SELECT gist_id, revision FROM temp.expired);
      DELETE FROM blob_set_members
       WHERE set_id NOT IN (SELECT set_id FROM gist_revisions WHERE set_id IS NOT NULL);
      DELETE FROM blob_sets
       WHERE set_id NOT IN (SELECT set_id FROM gist_revisions WHERE set_id IS NOT NULL);
      DROP TABLE temp.expired;
      DROP TABLE temp.pinned;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* 走らせる                                                              */
/* ------------------------------------------------------------------ */

/** 1 つの形の結果。 */
export interface ShapeResult {
  readonly shape: Shape;
  /** 保存した後 (片付けの前) の台帳。 */
  readonly saved: Capacity;
  /** 片付けた後の台帳。 */
  readonly retained: Capacity;
  /**
   * 保存 1 回の書き込み行数。1 版目 (作品の平均) と、最後の 10 版 (作品と版の平均)。
   * キー短縮は本体のコードで書けないので null (行数は行 ID なしと同じ。代理キーの行が
   * 作品ごとに 1 回増える)。
   */
  readonly firstSaveWrites: number | null;
  readonly steadySaveWrites: number | null;
  /** 保存の書き込み行数の合計。 */
  readonly saveWrites: number | null;
  /** 片付けの台帳の書き込み行数 (続きの位置 `gc_state` を除く)。 */
  readonly retainWrites: number | null;
  /** 片付けで消した版の数。 */
  readonly removed: number;
}

/** 比べる形。 */
export type Shape = "current" | "without-rowid" | "short-keys" | "sets";

export const SHAPE_LABELS: Record<Shape, string> = {
  current: "現行",
  "without-rowid": "行 ID なし",
  "short-keys": "キー短縮",
  sets: "素材集合の共有",
};

/** 移行 (と切り戻し) の容量と書き込み行数。 */
export interface MigrationResult {
  /** 移行の前のファイルのページ数。 */
  readonly beforePages: number;
  /** 途中でいちばん大きくなったファイルのページ数。 */
  readonly peakPages: number;
  /** 移行の後のファイルのページ数 (空きページを含む)。 */
  readonly afterPages: number;
  /** 移行の後の空きページ。 */
  readonly afterFreePages: number;
  /** 行を写す書き込み行数 (トリガーで数える)。 */
  readonly copyWrites: number;
  /** 索引を作る行数 (作った索引の行数の和。D1 がこれを書き込みに数えるかは確かめていない)。 */
  readonly indexRows: number;
}

/** 1 つの組の結果。 */
export interface ScenarioResult {
  readonly scenario: Scenario;
  readonly shapes: readonly ShapeResult[];
  /** 今の形 (片付けた後) を行 ID なしへ移す。 */
  readonly migration: MigrationResult;
  /** 行 ID なしから今の形へ戻す。 */
  readonly rollback: MigrationResult;
}

/** 片付けの上限。1 回の起動で最後まで回す (予算の比較は ADR 0133・0145 の実測に任せる)。 */
const UNBOUNDED = {
  queryBudget: Number.MAX_SAFE_INTEGER,
  pageSize: 50,
  revisionLimit: 900,
  timeBudgetMs: Number.POSITIVE_INFINITY,
};

/** 作品の行を置く。版の行は保存が書く。 */
function addSketches(db: DatabaseSync, scenario: Scenario): void {
  db.exec(
    `INSERT OR IGNORE INTO users (id, login, created_at, updated_at)
     VALUES (1, 'measure', 0, 0)`
  );
  const insert = db.prepare(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
     VALUES (?, 1, ?, 't', 'public', 0, 0)`
  );
  for (let sketch = 0; sketch < scenario.sketches; sketch += 1) {
    insert.run(sketchIdOf(sketch), gistIdOf(sketch));
  }
}

/** `through` 版まで保存した時点の、作品ごとの止めた版 (今の版と顔)。 */
export function pinnedRevisions(
  scenario: Scenario,
  through: number
): (readonly [string, string])[] {
  return Array.from({ length: scenario.sketches }, (_, sketch) => {
    const latest = revisionOf(sketch, through);
    const face =
      scenario.pinned && through > PINNED_VERSION
        ? revisionOf(sketch, PINNED_VERSION)
        : latest;
    return [latest, face] as const;
  }).flatMap(([latest, face], sketch) => [
    [gistIdOf(sketch), latest] as const,
    [gistIdOf(sketch), face] as const,
  ]);
}

/** 作品の今の版と顔を置く (保存の経路が `sketches` に書く分。台帳ではないので数えない)。 */
function pointSketches(
  db: DatabaseSync,
  scenario: Scenario,
  through: number
): void {
  const update = db.prepare(
    `UPDATE sketches SET current_revision = ?, published_revision = ? WHERE id = ?`
  );
  const pinned = pinnedRevisions(scenario, through);
  for (let sketch = 0; sketch < scenario.sketches; sketch += 1) {
    update.run(
      pinned[sketch * 2]?.[1] ?? null,
      pinned[sketch * 2 + 1]?.[1] ?? null,
      sketchIdOf(sketch)
    );
  }
}

/** 1 つの形の台帳の操作。 */
interface LedgerRun {
  save(
    gistId: string,
    revision: string,
    digests: readonly string[],
    now: number
  ): Promise<void> | void;
  /** 片付けの前に、`through` 版まで保存した作品の今の版と顔を置く (`sketches` を持つ形だけ)。 */
  point?(through: number): void;
  /** `through` 版まで保存した日の終わりの片付け。消した版の数を返す。 */
  retain(through: number): Promise<number> | number;
  /** 容量を数える。今の形はキー短縮へコピーした容量も返す。 */
  measure(): Capacity[];
}

interface DriveResult {
  readonly firstSaveWrites: number;
  readonly steadySaveWrites: number;
  readonly saveWrites: number;
  readonly retainWrites: number;
  readonly removed: number;
  /** 最後の片付けの前。 */
  readonly saved: Capacity[];
  /** 最後の片付けの後。 */
  readonly retained: Capacity[];
}

/** 版を外側に回して作品の間で交互に保存し、日の終わりごとに片付ける。 */
async function drive(
  scenario: Scenario,
  counter: WriteCounter,
  run: LedgerRun
): Promise<DriveResult> {
  const sets = Array.from({ length: scenario.sketches }, (_, sketch) =>
    assetSets(sketch, scenario)
  );
  const dayEnds = new Set(
    Array.from({ length: scenario.days }, (_, day) =>
      Math.round(((day + 1) * scenario.versions) / scenario.days)
    )
  );
  const steadyFrom = Math.max(2, scenario.versions - 9);
  let first = 0;
  let steady = 0;
  let steadyCount = 0;
  let saveWrites = 0;
  let retainWrites = 0;
  let removed = 0;
  let saved: Capacity[] = [];
  counter.take();
  for (let version = 1; version <= scenario.versions; version += 1) {
    for (let sketch = 0; sketch < scenario.sketches; sketch += 1) {
      await run.save(
        gistIdOf(sketch),
        revisionOf(sketch, version),
        sets[sketch]?.[version - 1] ?? [],
        savedAt(sketch, version)
      );
    }
    const writes = sumWrites(counter.take());
    saveWrites += writes;
    if (version === 1) first = writes;
    if (version >= steadyFrom) {
      steady += writes;
      steadyCount += scenario.sketches;
    }
    if (dayEnds.has(version)) {
      // 作品の今の版と顔は本番では保存の経路が書く (トリガーの書き込みも含めて片付けに数えない)。
      run.point?.(version);
      if (version === scenario.versions) saved = run.measure();
      counter.take();
      removed += await run.retain(version);
      retainWrites += sumWrites(counter.take(), [STATE_TABLE]);
    }
  }
  return {
    firstSaveWrites: first / scenario.sketches,
    steadySaveWrites: steadyCount === 0 ? 0 : steady / steadyCount,
    saveWrites,
    retainWrites,
    removed,
    saved,
    retained: run.measure(),
  };
}

const capacityAt = (list: readonly Capacity[], index: number): Capacity => {
  const capacity = list[index];
  if (capacity === undefined) throw new Error(`容量が無い: ${index}`);
  return capacity;
};

/** キー短縮の形の容量。今の台帳を、別に ATTACH した DB へ短いキーでコピーして数える。 */
export function measureShortKeys(db: DatabaseSync): Capacity {
  db.exec(`ATTACH DATABASE ':memory:' AS short_keys`);
  try {
    copyAsShortKeys(db, "short_keys");
    return measureCapacity(db, SHORT_KEY_TABLES, "short_keys");
  } finally {
    db.exec(`DETACH DATABASE short_keys`);
  }
}

/** 本体のコードで走らせた結果と、片付けの後の DB。 */
export interface CodeRun {
  readonly result: ShapeResult;
  /** キー短縮へコピーした容量 (今の形のときだけ)。 */
  readonly shortKeys: ShapeResult | null;
  readonly db: DatabaseSync;
}

/** 本体のコードで、今の形か行 ID なしの形を走らせる。 */
export async function runCodeShape(
  code: LedgerCode,
  scenario: Scenario,
  shape: "current" | "without-rowid"
): Promise<CodeRun> {
  const db = migratedDatabase();
  if (shape === "without-rowid") {
    for (const sql of withoutRowidMigration(db)) db.exec(sql);
  }
  addSketches(db, scenario);
  const counter = WriteCounter.install(db);
  const d1 = asD1(db);
  const driven = await drive(scenario, counter, {
    save: (gistId, revision, digests, now) =>
      code.recordRevision(d1, gistId, revision, digests, now),
    point: (through) => pointSketches(db, scenario, through),
    retain: async () => {
      const report = await code.retainRevisions(
        d1,
        { delete: async () => {} },
        RETAIN_AT,
        { limits: UNBOUNDED }
      );
      if (report.error !== undefined || !report.wrapped) {
        throw new Error(
          `片付けが最後まで回りませんでした: ${report.error ?? "途中で止まった"}`
        );
      }
      return report.removed;
    },
    measure: () =>
      shape === "current"
        ? [measureCapacity(db), measureShortKeys(db)]
        : [measureCapacity(db)],
  });
  const { saved, retained, ...writes } = driven;
  const result: ShapeResult = {
    shape,
    saved: capacityAt(saved, 0),
    retained: capacityAt(retained, 0),
    ...writes,
  };
  const shortKeys: ShapeResult | null =
    shape === "current"
      ? {
          shape: "short-keys",
          saved: capacityAt(saved, 1),
          retained: capacityAt(retained, 1),
          firstSaveWrites: null,
          steadySaveWrites: null,
          saveWrites: null,
          retainWrites: null,
          removed: driven.removed,
        }
      : null;
  return { result, shortKeys, db };
}

/** 素材集合の共有の形を走らせる。片付けで残す版は本体と同じ規則で選ぶ。 */
export async function runSetShape(
  scenario: Scenario,
  retention: number
): Promise<{ readonly result: ShapeResult; readonly db: DatabaseSync }> {
  const db = new DatabaseSync(":memory:");
  db.exec(SET_SCHEMA);
  const counter = WriteCounter.install(db);
  const driven = await drive(scenario, counter, {
    save: (gistId, revision, digests, now) =>
      recordWithSets(db, gistId, revision, digests, now),
    retain: (through) => {
      const count = () =>
        Number(
          (
            db.prepare(`SELECT COUNT(*) AS n FROM gist_revisions`).get() as {
              n: number;
            }
          ).n
        );
      const before = count();
      retainWithSets(db, retention, pinnedRevisions(scenario, through));
      return before - count();
    },
    measure: () => [measureCapacity(db, SET_TABLES)],
  });
  const { saved, retained, ...writes } = driven;
  return {
    db,
    result: {
      shape: "sets",
      saved: capacityAt(saved, 0),
      retained: capacityAt(retained, 0),
      ...writes,
    },
  };
}

/**
 * マイグレーションの文を順に流し、ファイルの大きさの最大と書き込み行数を測る。
 * 行を写す分はトリガーで数える (作った表に文ごとに張り直す)。索引を作る分は、作った索引の
 * 表の行数を足す。
 */
export function measureMigration(
  db: DatabaseSync,
  steps: readonly string[]
): MigrationResult {
  const pages = () =>
    Number(
      (db.prepare(`PRAGMA page_count`).get() as { page_count: number })
        .page_count
    );
  const counter = WriteCounter.install(db);
  counter.take();
  const beforePages = pages();
  let peakPages = beforePages;
  let indexRows = 0;
  for (const sql of steps) {
    db.exec(sql);
    const index = /^\s*CREATE INDEX \S+\s+ON (\w+)/i.exec(sql);
    if (index?.[1] !== undefined) {
      indexRows += Number(
        (
          db.prepare(`SELECT COUNT(*) AS n FROM ${quote(index[1])}`).get() as {
            n: number;
          }
        ).n
      );
    }
    peakPages = Math.max(peakPages, pages());
    counter.attach();
  }
  const copyWrites = sumWrites(counter.take());
  return {
    beforePages,
    peakPages,
    afterPages: pages(),
    afterFreePages: Number(
      (db.prepare(`PRAGMA freelist_count`).get() as { freelist_count: number })
        .freelist_count
    ),
    copyWrites,
    indexRows,
  };
}

/** 版の台帳に残っている版 (並べて 1 つの文字列にする。比べるため)。 */
export function keptRevisions(db: DatabaseSync): string {
  return (
    db
      .prepare(
        `SELECT gist_id || ':' || revision AS key FROM gist_revisions ORDER BY key`
      )
      .all() as { key: string }[]
  )
    .map((row) => row.key)
    .join("\n");
}

/** 1 つの組を、すべての形で測る。 */
export async function runScenario(
  code: LedgerCode,
  scenario: Scenario
): Promise<ScenarioResult> {
  const current = await runCodeShape(code, scenario, "current");
  const withoutRowid = await runCodeShape(code, scenario, "without-rowid");
  const sets = await runSetShape(scenario, code.retention);
  // 試作の片付けが本体と同じ版を残したか (残す版が違えば容量を比べられない)。
  const expected = keptRevisions(current.db);
  for (const [shape, db] of [
    ["without-rowid", withoutRowid.db],
    ["sets", sets.db],
  ] as const) {
    if (keptRevisions(db) !== expected) {
      throw new Error(`${shape} の片付けが現行と違う版を残した`);
    }
    db.close();
  }
  const migration = measureMigration(
    current.db,
    withoutRowidMigration(current.db)
  );
  const rollback = measureMigration(
    current.db,
    withoutRowidRollback(current.db)
  );
  current.db.close();
  return {
    scenario,
    shapes: [
      current.result,
      withoutRowid.result,
      ...(current.shortKeys === null ? [] : [current.shortKeys]),
      sets.result,
    ],
    migration,
    rollback,
  };
}

/* ------------------------------------------------------------------ */
/* 本体のコードを読む                                                     */
/* ------------------------------------------------------------------ */

/**
 * 本体の `recordRevision`・`retainRevisions`・`REVISION_RETENTION` を読む。
 *
 * 本体は Vite の解決 (拡張子の無い import・JSON の import) と Workers の `cloudflare:workers`
 * に頼るので、Node からは直接読めない。Vite のモジュールランナーで読み、`cloudflare:workers` は
 * 空の `env` に差し替える (`retainRevisions` は D1 と R2 を引数で受けるので、`env` は使わない)。
 */
export async function loadLedgerCode(): Promise<LedgerCode> {
  const { runnerImport } = await import("vite");
  const STUB = "\0measure-d1:cloudflare-workers";
  const config = {
    root: ROOT,
    configFile: false as const,
    logLevel: "silent" as const,
    plugins: [
      {
        name: "measure-d1-cloudflare-workers",
        enforce: "pre" as const,
        resolveId: (id: string) => (id === "cloudflare:workers" ? STUB : null),
        load: (id: string) => (id === STUB ? "export const env = {};" : null),
      },
    ],
  };
  const load = async (path: string) =>
    (
      await runnerImport<Record<string, unknown>>(
        fileURLToPath(
          new URL(`../apps/web/src/lib/sketches/${path}`, import.meta.url)
        ),
        config
      )
    ).module;
  const log = await load("revision-log.ts");
  const retention = await load("revision-retention.ts");
  const view = await load("revision-view.ts");
  return {
    retention: view.REVISION_RETENTION as number,
    recordRevision: log.recordRevision as LedgerCode["recordRevision"],
    retainRevisions: retention.retainRevisions as LedgerCode["retainRevisions"],
  };
}
