/**
 * 版の台帳 (`gist_revisions`) と素材の参照台帳 (`blob_refs`) を行 ID なし (WITHOUT ROWID) に組み直す
 * マイグレーション 0068 (#1027 / ADR 0157 決定 2)。約束は次のとおり。
 *
 * - 組み直しの前の台帳に当てても、2 表の中身・列・主キー・索引は変わらず、ほかの表とスキーマ
 *   (2 表を読むトリガー — 0065 の `sketches_edit_session_seal` — を含む) も変わらない。2 表は
 *   行 ID なし (`pragma_table_list.wr`) になる
 * - 作り直したトリガーは、組み直しの後も区切りで回を書く
 * - 本体のコードの振る舞いは行 ID の表と同じ: 過去版・提出版の再生 (版の一覧・`?rev=` の版の
 *   確かめ・版から引ける素材)、作品の削除と凍結、共有素材の回収の判断 (孤児の条件・
 *   `sketchesUsingBlob`・古い版の片付け・孤児の Gist)
 * - 切り戻しの SQL (`ROLLBACK_SQL`) で行 ID の表へ戻せ、戻すと組み直しの前と同じになる
 *
 * 振る舞いは、すべてのマイグレーションを当てた DB (行 ID なし) と、それに切り戻しの SQL を当てた
 * DB (行 ID の表) に同じ操作を本物のコードで流して突き合わせる。2 つの形で違いが出うるのは、行 ID を
 * 読む文と、並びを決め切らない問い合わせ (行 ID の表は挿入の順、行 ID なしは主キーの順で読みうる)。
 * そこで、同じ時刻の版と同じ更新時刻の作品を置き、行は主キーと逆の順に入れる。
 *
 * 既存の `shared-asset-refs.test.ts`・`gist-blobs.test.ts` は全マイグレーションを当てるので、そのまま
 * 行 ID なしの形で流れる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import {
  markOrphanBlobs,
  sketchesUsingBlob,
  unmarkRevivedBlobs,
} from "../src/lib/assets/store";
import {
  forgetOrphanGist,
  markOrphanGists,
} from "../src/lib/sketches/orphan-gists";
import {
  findRevision,
  listRevisions,
  recordRevision,
} from "../src/lib/sketches/revision-log";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import {
  RECENT_RETENTION_MS,
  REVISION_RETENTION,
} from "../src/lib/sketches/revision-view";
import { sealEdit } from "../src/lib/sketches/seal";
import {
  createSketchFromGist,
  deleteSketch,
  setCurrentRevision,
} from "../src/lib/sketches/store";

import { asD1 } from "./helpers/sqlite-d1";

// `orphan-gists.ts` は Cron の入口も持つので、Workers の env を読み込む。ここでは使わない。
vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const REBUILD = "0068_ledger_without_rowid.sql";
const LEDGER = ["gist_revisions", "blob_refs"] as const;

/**
 * 切り戻し (行 ID なし → 行 ID の表) の SQL。0068 の逆向きで、列・主キー・索引・トリガーは同じ。
 * 切り戻すときは、これを新しい番号のマイグレーションとして足す (D1 のマイグレーションは前にしか
 * 進まない)。その時点で 2 表を名前で挙げるトリガー・ビューが増えていれば、それも落として作り直す。
 *
 * `added` は 0068 の後に `gist_revisions` へ足した列。写し損ねるとその列ごと消えるので、列を足した
 * マイグレーションはここにも足す (足し忘れは下の突き合わせが落ちて気付く)。
 */
const rollbackSql = (added: readonly string[]) => `
DROP TRIGGER sketches_edit_session_seal;

CREATE TABLE gist_revisions_prev (
  gist_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  refs_revision TEXT,
${added.map((column) => `  ${column} ${column === "ran_at" ? "INTEGER" : "TEXT"},\n`).join("")}\
  PRIMARY KEY (gist_id, revision)
) STRICT;

INSERT INTO gist_revisions_prev (${["gist_id, revision, created_at, refs_revision", ...added].join(", ")})
SELECT ${["gist_id, revision, created_at, refs_revision", ...added].join(", ")} FROM gist_revisions;

CREATE TABLE blob_refs_prev (
  gist_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (gist_id, revision, sha256)
) STRICT;

INSERT INTO blob_refs_prev (gist_id, revision, sha256, created_at)
SELECT gist_id, revision, sha256, created_at FROM blob_refs;

DROP TABLE gist_revisions;

ALTER TABLE gist_revisions_prev RENAME TO gist_revisions;

CREATE INDEX gist_revisions_order
  ON gist_revisions (gist_id, created_at DESC, revision DESC);

DROP TABLE blob_refs;

ALTER TABLE blob_refs_prev RENAME TO blob_refs;

CREATE INDEX blob_refs_by_blob ON blob_refs (sha256);

CREATE TRIGGER sketches_edit_session_seal
AFTER UPDATE OF published_revision ON sketches
WHEN new.published_revision IS NOT NULL
 AND new.published_revision IS NOT old.published_revision
BEGIN
  INSERT INTO sketch_edit_sessions
    (sketch_id, seq, revision, sealed_after, sealed_through, first_revision_at)
  VALUES (
    new.id,
    COALESCE((SELECT MAX(e.seq) FROM sketch_edit_sessions e
               WHERE e.sketch_id = new.id), 0) + 1,
    new.published_revision,
    old.sealed_through,
    new.sealed_through,
    (SELECT MIN(r.created_at) FROM gist_revisions r
      WHERE r.gist_id = new.gist_id
        AND (old.sealed_through IS NULL OR r.created_at > old.sealed_through)
        AND r.created_at <= new.sealed_through)
  );
END;
`;

/** 今の台帳に当てる切り戻しの SQL (`save_id` は 0073、`pack` と `ran_at` は 0074)。 */
const ROLLBACK_SQL = rollbackSql(["save_id", "pack", "ran_at"]);

const OWNER = 7;
const NOW = 1_800_000_000_000;
/** 仕込んだ版が直近の編集 (24 時間 — #914) に入らなくなった時刻。 */
const LATER = NOW + 2 * RECENT_RETENTION_MS;

const migrationNames = () =>
  readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();

function migrate(sqlite: DatabaseSync, names: readonly string[]): void {
  for (const name of names) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
}

/** `node:sqlite` の行 (null プロトタイプ) を素のオブジェクトへ。 */
const plain = (rows: readonly object[]) => rows.map((row) => ({ ...row }));

/** 組み直しの手前までを当てた DB (行 ID の表)。 */
function beforeRebuild(): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  migrate(
    sqlite,
    migrationNames().filter((name) => name < REBUILD)
  );
  return sqlite;
}

/* ------------------------------------------------------------------ */
/* 形と中身                                                              */
/* ------------------------------------------------------------------ */

/** 表の形: 列・主キー・自分で作った索引 (並びと向き)・STRICT・行 ID の有無。 */
function tableShape(sqlite: DatabaseSync, table: string) {
  const columns = plain(
    sqlite
      .prepare(
        `SELECT name, type, "notnull", dflt_value, pk, hidden
           FROM pragma_table_xinfo(?) ORDER BY cid`
      )
      .all(table)
  );
  const indexes = (
    sqlite
      .prepare(
        `SELECT name, "unique", partial FROM pragma_index_list(?)
          WHERE origin = 'c' ORDER BY name`
      )
      .all(table) as { name: string }[]
  ).map((index) => ({
    ...index,
    // 索引の後ろに付く列 (行 ID の表は rowid、行 ID なしは主キー) は形の違いそのものなので見ない。
    keys: plain(
      sqlite
        .prepare(
          `SELECT name, "desc", coll FROM pragma_index_xinfo(?)
            WHERE key = 1 ORDER BY seqno`
        )
        .all(index.name)
    ),
  }));
  const list = sqlite
    .prepare(
      `SELECT strict, wr FROM pragma_table_list
        WHERE schema = 'main' AND name = ?`
    )
    .get(table) as { strict: number; wr: number };
  return { columns, indexes, strict: list.strict, withoutRowid: list.wr };
}

/**
 * 2 表の CREATE TABLE と主キーの索引を除いたスキーマ (ほかの表・すべての索引・トリガー・ビュー)。
 * 索引とトリガーは定義の文 (`sql`) ごと比べる。
 */
function restOfSchema(sqlite: DatabaseSync) {
  return plain(
    sqlite
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_schema
          WHERE NOT (type = 'table' AND name IN ('gist_revisions', 'blob_refs'))
            AND name NOT LIKE 'sqlite_autoindex_gist_revisions_%'
            AND name NOT LIKE 'sqlite_autoindex_blob_refs_%'
          ORDER BY type, name`
      )
      .all()
  );
}

/** すべての表の中身 (表ごとに行を並べ替えて)。 */
function content(sqlite: DatabaseSync): Record<string, string[]> {
  const tables = sqlite
    .prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      sqlite
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ])
  );
}

const snapshot = (sqlite: DatabaseSync) => ({
  content: content(sqlite),
  schema: restOfSchema(sqlite),
  ledger: LEDGER.map((table) => tableShape(sqlite, table)),
});

/* ------------------------------------------------------------------ */
/* 組み直しの前の台帳                                                     */
/* ------------------------------------------------------------------ */

/** 版の SHA。番号が大きいほど辞書順で前 (行を主キーと逆の順に入れるため)。 */
const rev = (n: number) => String(9_999 - n).padStart(40, "0");
/** 素材の sha256。 */
const asset = (n: number) => String(n).padStart(64, "0");

/**
 * 組み直しの前の形に、本番にありうる行を SQL で直接置く (後のマイグレーションで本体のコードが
 * 変わっても、この形のまま書けるように)。
 *
 * - 同じ時刻の版 (並びが SHA で決まる)・持ち主を指す版 (`refs_revision` — ADR 0145)・
 *   片付けで台帳から消えた持ち主の参照の行・実体の無い sha256 の参照の行
 * - 区切り (トリガーが回を書く) を 1 回
 */
function fillLegacy(sqlite: DatabaseSync): void {
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${String(OWNER)}, 'owner', NULL, 0, 0)`
  );
  const sketch = sqlite.prepare(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
     VALUES (?, ?, ?, 't', 'public', 0, 0)`
  );
  sketch.run("AAAAAAAAAAAAAAAA", OWNER, "g-a");
  sketch.run("BBBBBBBBBBBBBBBB", OWNER, "g-b");
  const version = sqlite.prepare(
    `INSERT INTO gist_revisions (gist_id, revision, created_at, refs_revision)
     VALUES (?, ?, ?, ?)`
  );
  const ref = sqlite.prepare(
    `INSERT INTO blob_refs (gist_id, revision, sha256, created_at) VALUES (?, ?, ?, ?)`
  );
  // 片付けで台帳から消えた持ち主 (rev 0) の行。続く版がまだ指している。
  ref.run("g-a", rev(0), asset(1), 1_000);
  for (let n = 1; n <= 8; n += 1) {
    const at = 1_000 + Math.floor(n / 3) * 1_000;
    // 5 版目で素材を替える。替えた版が自分で行を持ち、続く版はそれを指す。
    const owner = n < 5 ? rev(0) : rev(5);
    version.run("g-a", rev(n), at, n === 5 ? null : owner);
    if (n === 5) {
      ref.run("g-a", rev(n), asset(1), at);
      ref.run("g-a", rev(n), asset(2), at);
    }
  }
  version.run("g-b", rev(1), 1_500, null);
  ref.run("g-b", rev(1), asset(1), 1_500);
  // 実体の無い sha256 (利用者が手で書いたマニフェスト — 0005)。
  ref.run("g-b", rev(1), "f".repeat(64), 1_500);
  sqlite.exec(
    `INSERT INTO blobs (sha256, size, mime, created_at)
     VALUES ('${asset(1)}', 1, 'image/png', 0), ('${asset(2)}', 1, 'image/png', 0)`
  );
  sqlite
    .prepare(
      `UPDATE sketches SET current_revision = ?1, published_revision = ?1, sealed_through = ?2
        WHERE id = 'AAAAAAAAAAAAAAAA'`
    )
    .run(rev(4), 2_000);
}

/** 区切り 1 回 (トリガーが回を書く)。同じ時刻の版を 2 つ足してから、そのうちの 1 つで区切る。 */
function sealAgain(sqlite: DatabaseSync): void {
  const version = sqlite.prepare(
    `INSERT INTO gist_revisions (gist_id, revision, created_at, refs_revision)
     VALUES ('g-a', ?, 9_000, NULL)`
  );
  version.run(rev(20));
  version.run(rev(21));
  sqlite
    .prepare(
      `UPDATE sketches SET current_revision = ?1, published_revision = ?1, sealed_through = 9000
        WHERE id = 'AAAAAAAAAAAAAAAA'`
    )
    .run(rev(21));
}

const sessions = (sqlite: DatabaseSync) =>
  plain(
    sqlite
      .prepare(
        `SELECT sketch_id, seq, revision, sealed_after, sealed_through, first_revision_at, legacy
           FROM sketch_edit_sessions ORDER BY sketch_id, seq`
      )
      .all()
  );

describe("組み直しのマイグレーション (0068)", () => {
  it("組み直しの前の台帳に当てても中身と定義は変わらず、2 表が行 ID なしになる", () => {
    const sqlite = beforeRebuild();
    fillLegacy(sqlite);
    const before = snapshot(sqlite);
    expect(before.ledger.map((shape) => shape.withoutRowid)).toEqual([0, 0]);
    // 2 表を読むトリガーがあり、組み直しはそれを落として作り直す (無ければ付け替えは素通りする)
    expect(JSON.stringify(before.schema)).toContain("FROM gist_revisions r");

    migrate(sqlite, [REBUILD]);

    const after = snapshot(sqlite);
    expect(after.content).toEqual(before.content);
    expect(after.schema).toEqual(before.schema);
    expect(after.ledger).toEqual(
      before.ledger.map((shape) => ({ ...shape, withoutRowid: 1 }))
    );
    // 主キーの索引の木が無くなる (表そのものが主キーの木)
    expect(
      sqlite
        .prepare(
          `SELECT name FROM sqlite_schema WHERE name LIKE 'sqlite_autoindex_%'
            AND tbl_name IN ('gist_revisions', 'blob_refs')`
        )
        .all()
    ).toEqual([]);
    expect(plain(sqlite.prepare("PRAGMA integrity_check").all())).toEqual([
      { integrity_check: "ok" },
    ]);
  });

  it("作り直したトリガーは、組み直しの後も区切りで同じ回を書く", () => {
    const legacy = beforeRebuild();
    const rebuilt = beforeRebuild();
    for (const sqlite of [legacy, rebuilt]) fillLegacy(sqlite);
    migrate(rebuilt, [REBUILD]);
    for (const sqlite of [legacy, rebuilt]) sealAgain(sqlite);

    expect(sessions(rebuilt)).toEqual(sessions(legacy));
    // 2 回目の回は、前の境 (2,000) の後に載った版の最初の時刻から
    expect(sessions(rebuilt).at(-1)).toMatchObject({
      seq: 2,
      revision: rev(21),
      sealed_after: 2_000,
      sealed_through: 9_000,
      first_revision_at: 3_000,
    });
  });

  it("切り戻しの SQL で行 ID の表へ戻すと、組み直しの前と同じになる", () => {
    const sqlite = beforeRebuild();
    fillLegacy(sqlite);
    const before = snapshot(sqlite);
    migrate(sqlite, [REBUILD]);
    sqlite.exec(rollbackSql([]));
    expect(snapshot(sqlite)).toEqual(before);
    expect(plain(sqlite.prepare("PRAGMA integrity_check").all())).toEqual([
      { integrity_check: "ok" },
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* 本体のコードの振る舞い                                                  */
/* ------------------------------------------------------------------ */

const A = "AAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBB";
const C = "CCCCCCCCCCCCCCCC";
const SKETCHES = [
  [A, "g-a"],
  [B, "g-b"],
  [C, "g-c"],
] as const;
/** どの作品からも指されていない Gist。辞書順で B の Gist より後。 */
const ORPHAN_GIST = "g-z";
const EDITED = { fingerprint: "edited", template: false } as const;
/** N の外に出る版の数。 */
const EXPIRED = 7;
const TOTAL = REVISION_RETENTION + EXPIRED;
/** 作品 A の提出版 (N の外)。 */
const SUBMITTED = 2;
/** 作品 A の素材。5 版ごとに 1 点を替えて戻す (持ち主の版が入れ替わる — ADR 0145)。 */
const assetsOfA = (n: number) => [
  asset(1),
  asset(Math.floor(n / 5) % 2 === 0 ? 2 : 3),
];
const ALL_ASSETS = [1, 2, 3, 4, 5].map(asset);

/** すべてのマイグレーションを当てた DB。`rowid` なら切り戻しの SQL で行 ID の表へ戻す。 */
class Twin {
  readonly sqlite = new DatabaseSync(":memory:");
  readonly db: D1Database;
  readonly bucket = {
    put: async () => {},
    delete: async () => {},
  } as unknown as R2Bucket;

  constructor(rowid: boolean) {
    migrate(this.sqlite, migrationNames());
    if (rowid) this.sqlite.exec(ROLLBACK_SQL);
    // スタジオの提出は作品・コレクション・利用者を指す (外部キー)。ここでは版の列だけを見る。
    this.sqlite.exec("PRAGMA foreign_keys = OFF");
    this.db = asD1(this.sqlite);
  }

  query(sql: string, ...args: (string | number)[]): unknown[] {
    return plain(this.sqlite.prepare(sql).all(...args));
  }

  /** エディタの保存と同じ順で、台帳へ載せてから配信の版を進める。 */
  async save(
    id: string,
    gist: string,
    n: number,
    digests: readonly string[],
    at: number
  ): Promise<void> {
    await recordRevision(this.db, gist, rev(n), digests, at);
    await setCurrentRevision(this.db, id, rev(n), null, at, EDITED);
  }

  /** 操作の後に、2 つの形で揃うべきもの。 */
  async observe() {
    const gists = SKETCHES.map(([, gist]) => gist);
    const sealed = this.query(
      `SELECT sealed_through FROM sketches WHERE id = ?`,
      A
    )[0] as { sealed_through: number | null } | undefined;
    const using: Record<string, unknown> = {};
    for (const sha256 of ALL_ASSETS) {
      using[sha256] = {
        first: await sketchesUsingBlob(this.db, OWNER, sha256, 1),
        all: await sketchesUsingBlob(this.db, OWNER, sha256, 10),
      };
    }
    await unmarkRevivedBlobs(this.db);
    await markOrphanBlobs(this.db, NOW, 1_000);
    return {
      // 版の一覧 (作者・スタジオの差分は全部、作者以外は区切りまで、履歴の窓は 5 版)
      revisions: await Promise.all(
        gists.map((gist) => listRevisions(this.db, gist, 1_000))
      ),
      window: await listRevisions(this.db, "g-a", 5),
      visible: await listRevisions(
        this.db,
        "g-a",
        5,
        sealed?.sealed_through ?? null
      ),
      // `?rev=` の版の確かめ (台帳にある版・片付けた版・別の Gist の版)
      found: await Promise.all([
        findRevision(this.db, "g-a", rev(TOTAL - 1)),
        findRevision(this.db, "g-a", rev(SUBMITTED)),
        findRevision(this.db, "g-a", rev(SUBMITTED + 1)),
        findRevision(this.db, "g-b", rev(TOTAL - 1)),
      ]),
      // 版から引ける素材 (持ち主を 1 回引く — ADR 0145)
      refs: this.query(
        `SELECT v.gist_id, v.revision, group_concat(r.sha256, ',' ORDER BY r.sha256) AS digests
           FROM gist_revisions v
           LEFT JOIN blob_refs r
             ON r.gist_id = v.gist_id
            AND r.revision = COALESCE(v.refs_revision, v.revision)
          GROUP BY v.gist_id, v.revision
          ORDER BY v.gist_id, v.revision`
      ),
      using,
      orphans: this.query(
        `SELECT sha256 FROM blobs WHERE orphaned_at IS NOT NULL ORDER BY sha256`
      ),
      gistBlobs: this.query(
        `SELECT gist_id, sha256 FROM gist_blobs ORDER BY gist_id, sha256`
      ),
      sessions: sessions(this.sqlite),
      ledger: content(this.sqlite),
    };
  }
}

/** 同じ操作の並びを流し、節目ごとに観たものを返す。 */
async function play(twin: Twin) {
  const seen: Record<string, unknown> = {};
  const look = async (label: string) => {
    seen[label] = await twin.observe();
  };
  twin.sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${String(OWNER)}, 'owner', NULL, 0, 0)`
  );
  for (const [id, gist] of SKETCHES) {
    await createSketchFromGist(
      twin.db,
      OWNER,
      { title: id, description: "", visibility: "public" },
      gist,
      true,
      0,
      null,
      id
    );
  }
  // 実体だけを置く (所有は付けない — 参照だけが実体を守る)。
  for (const sha256 of ALL_ASSETS) {
    twin.sqlite
      .prepare(
        `INSERT INTO blobs (sha256, size, mime, created_at)
         VALUES (?, 1, 'image/png', 0)`
      )
      .run(sha256);
  }

  // 作品から引かれなくなった Gist の台帳 (孤児の Gist の候補。B より先に入れる)。
  await recordRevision(twin.db, ORPHAN_GIST, rev(0), [], NOW - 2_000);

  // 作品 A は N を超える。3 版ごとに同じ時刻 (時刻の同じ版の並びは SHA で決まる)。
  // 途中で 2 回区切り、提出版を N の外に止める。
  for (let n = 0; n < TOTAL; n += 1) {
    const at = NOW - 1_000_000 + Math.floor(n / 3) * 1_000;
    await twin.save(A, "g-a", n, assetsOfA(n), at);
    if (n === 40 || n === TOTAL - 10) await sealEdit(twin.db, A, at + 1);
  }
  twin.sqlite
    .prepare(
      `INSERT INTO studio_entries
         (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('col', ?, ?, 0, ?, 'entry')`
    )
    .run(A, OWNER, rev(SUBMITTED));
  // 作品 B・C は A と素材を共有し、C だけが使う素材もある。C の行を先に入れる。
  for (let n = 0; n < 3; n += 1) {
    await twin.save(C, "g-c", n, [asset(1), asset(4)], NOW - 500 + n);
    await twin.save(B, "g-b", n, [asset(1), asset(5)], NOW - 500 + n);
  }
  // 一覧の並び (更新時刻) を揃える (`sketchesUsingBlob` の同点)。
  twin.sqlite.exec(`UPDATE sketches SET updated_at = 1`);
  await look("保存の後");

  const retained = await retainRevisions(twin.db, twin.bucket, LATER);
  seen["片付けた版"] = retained.removed;
  await look("片付けの後");

  // 凍結 (Gist が消えた — ADR 0026)。止めた版 (今の版・顔・提出版) の外は片付く。
  twin.sqlite
    .prepare(`UPDATE sketches SET gist_deleted_at = ? WHERE id = ?`)
    .run(NOW, A);
  seen["凍結の後に片付けた版"] = (
    await retainRevisions(twin.db, twin.bucket, LATER)
  ).removed;
  await look("凍結の後");

  seen["削除した Gist"] = await deleteSketch(twin.db, C, OWNER, NOW);
  await look("削除の後");

  // どの作品からも引けなくなった Gist。候補が 2 つ (B と、最初から作品の無い Gist) あるところに
  // 1 件だけ印を付ける。
  twin.sqlite.exec(`DELETE FROM sketches WHERE id IN ('${B}', '${C}')`);
  seen["孤児の印"] = [
    await markOrphanGists(twin.db, NOW, 1),
    twin.query(`SELECT gist_id FROM orphan_gists ORDER BY gist_id`),
  ];
  await forgetOrphanGist(twin.db, "g-b");
  await look("孤児の Gist の回収の後");
  return seen;
}

describe("組み直しの後も、本体のコードの振る舞いは行 ID の表と同じ", () => {
  it("版の一覧・版の確かめ・引ける素材・回収の判断・片付け・凍結・削除", async () => {
    const rowid = new Twin(true);
    const current = new Twin(false);
    expect(
      [rowid, current].map((twin) =>
        LEDGER.map((table) => tableShape(twin.sqlite, table).withoutRowid)
      )
    ).toEqual([
      [0, 0],
      [1, 1],
    ]);

    const expected = await play(rowid);
    const actual = await play(current);
    expect(actual).toEqual(expected);

    // 突き合わせが空振りしていないか (観たものが中身を持つ)。
    const saved = expected["保存の後"] as Awaited<ReturnType<Twin["observe"]>>;
    expect(saved.revisions[0]).toHaveLength(TOTAL);
    // 履歴の窓に同じ時刻の版が並ぶ
    expect(new Set(saved.window.map((entry) => entry.createdAt)).size).toBe(2);
    expect(saved.visible.length).toBeGreaterThan(0);
    expect(saved.sessions).toHaveLength(2);
    expect((saved.using[asset(1)] as { all: unknown[] }).all).toHaveLength(3);
    expect(expected["片付けた版"]).toBe(EXPIRED - 1);
    const frozen = expected["凍結の後"] as typeof saved;
    expect(frozen.found.map((entry) => entry?.revision ?? null)).toEqual([
      rev(TOTAL - 1),
      rev(SUBMITTED),
      null,
      null,
    ]);
    const deleted = expected["削除の後"] as typeof saved;
    expect(deleted.orphans).toEqual([{ sha256: asset(4) }]);
    expect(expected["孤児の印"]).toEqual([1, [{ gist_id: "g-b" }]]);
  });
});
