/**
 * 作品ごとに最新 N 版と止めた版だけを残す片付け (#700 / ADR 0109 決定 2・5、#799 / ADR 0133)。
 *
 * SQL の中にある性質なので、Node 同梱の SQLite に実際のマイグレーションをすべて当てて、
 * 本物の文を流して確かめる (`gist-blobs.test.ts` と同じ形)。R2 は偽物。約束は次のとおり。
 *
 * - 台帳の新しい方から N 版は残す。N ちょうどなら何も消さない
 * - 24 時間以内に載った版は、N の外でも作品ごとの上限まで残す (#914 / ADR 0914)
 * - 止めた版 (今の版・作品の顔・スタジオに出した版) は N の外でも残す
 * - 消す版の `blob_refs` は `gist_blobs` へ写してから消す
 * - 凍結した作品は止めた版だけを残し、`gist_blobs` を落とす
 * - 候補は消せる版が実際にある作品だけ。N の外が止めた版だけの作品は見に行かない
 * - まとめて受け取った版は組ごと消す。組のどれかを残す間は、組の全部の版が読める (#913)
 * - 消す順は R2 → D1。回の途中で失敗したら、次の起動がその回からやり直す
 * - 1 起動は D1 の予算と実時間の目安で止まり、次の起動が続きから再開する。1 作品の消す版が
 *   1 回に収まらなくても、同じ起動の次の回が続ける
 * - 片付けの最中に保存が来ても、新しい版を消さない
 * - 想定する流入量では、複数回の起動で滞留が解消する (合成データ)
 */

import { readdirSync, readFileSync } from "node:fs";
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementSync,
} from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  RETENTION_LIMITS,
  type RetentionLimits,
  retainRevisions,
  ROUND_QUERIES,
  STATE_QUERIES,
} from "../src/lib/sketches/revision-retention";
import { packKey, revisionKey } from "../src/lib/sketches/revision-store";
import {
  RECENT_RETENTION_LIMIT,
  RECENT_RETENTION_MS,
  REVISION_RETENTION,
} from "../src/lib/sketches/revision-view";
import {
  buildActivityTimeline,
  timelineStartDate,
  tokyoDate,
  tokyoDayStartMs,
} from "../src/lib/users/activity";
import { listTimelineSketchesByOwner } from "../src/lib/users/profile";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

let sqlite: DatabaseSync;
/** 仕込みの文の控え (SQL ごと)。`beforeEach` でデータベースと一緒に作り直す。 */
let prepared: Map<string, StatementSync>;
let db: D1Database;
/** D1 へ送ったクエリの数 (batch は 1 と数える — ADR 0047)。 */
let queries: number;
/** 何回目の batch を失敗させるか (1 から数える)。null なら失敗させない。 */
let failBatchOn: number | null;
let batches: number;

function asD1(): D1Database {
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => {
      queries += 1;
      return Promise.resolve({ results: sqlite.prepare(sql).all(...args) });
    },
    first: () => {
      queries += 1;
      return Promise.resolve(sqlite.prepare(sql).get(...args) ?? null);
    },
    run: () => {
      queries += 1;
      const info = sqlite.prepare(sql).run(...args);
      return Promise.resolve({ meta: { changes: Number(info.changes) } });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Statement[]) => {
      queries += 1;
      batches += 1;
      if (batches === failBatchOn) {
        return Promise.reject(new Error("D1 の不調"));
      }
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(({ sql, args }) =>
          sqlite.prepare(sql).run(...args)
        );
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

/** 偽の R2。置いたキーの集合を持つ。 */
interface FakeBucket {
  readonly keys: Set<string>;
  failDelete: boolean;
  /** 何回目の削除を失敗させるか (1 から数える)。 */
  failDeleteOn: number | null;
  deletes: number;
  /** 削除 1 回ごとのキーの数。 */
  readonly sizes: number[];
  /** 削除の最中に走らせる処理 (片付けの最中の保存を模す)。 */
  onDelete: (() => void) | null;
}

let r2: FakeBucket;

function bucket(): R2Bucket {
  return {
    delete: (keys: string | string[]) => {
      r2.deletes += 1;
      if (r2.failDelete || r2.deletes === r2.failDeleteOn) {
        return Promise.reject(new Error("R2 の不調"));
      }
      const list = Array.isArray(keys) ? keys : [keys];
      r2.sizes.push(list.length);
      for (const key of list) r2.keys.delete(key);
      r2.onDelete?.();
      return Promise.resolve();
    },
  } as unknown as R2Bucket;
}

const OWNER = 7;
const NOW = 1_800_000_000_000;
const DAY = RECENT_RETENTION_MS;
/** 直近の編集 (24 時間 — #914) に入らない時刻。版の仕込みはここから始める。 */
const OLD = NOW - 2 * DAY;

/** 版の SHA。`rev<n>` で、n が大きいほど新しい。 */
const rev = (n: number) => `rev${String(n).padStart(4, "0")}`;

interface SketchSetup {
  readonly id: string;
  readonly gist: string;
  /** 台帳に載せる版の数 (rev0 が最古)。 */
  readonly count: number;
  readonly current?: number;
  readonly published?: number;
  readonly frozen?: boolean;
  /** 版の保存時刻の起点。既定は `OLD`。 */
  readonly at?: number;
}

/**
 * 仕込みの文を SQL ごとに 1 度だけ組んで使い回す。行ごとに組み直すと、予算のテストが仕込む
 * 十数万行では文を組む時間が仕込みの大半を占め、負荷の高いときにテストの時間切れに届いた (#936)。
 */
function statement(sql: string): StatementSync {
  let cached = prepared.get(sql);
  if (cached === undefined) {
    cached = sqlite.prepare(sql);
    prepared.set(sql, cached);
  }
  return cached;
}

function addSketch(setup: SketchSetup): void {
  const current = setup.current ?? setup.count - 1;
  const at = setup.at ?? OLD;
  statement(
    `INSERT INTO sketches
       (id, owner_id, gist_id, title, visibility, created_at, updated_at,
        current_revision, published_revision, gist_deleted_at)
     VALUES (?, ?, ?, 'sketch', 'public', 0, 0, ?, ?, ?)`
  ).run(
    setup.id,
    OWNER,
    setup.gist,
    rev(current),
    rev(setup.published ?? current),
    setup.frozen === true ? NOW : null
  );
  for (let n = 0; n < setup.count; n += 1) addRevision(setup.gist, n, at + n);
}

/** 版を 1 つ台帳に載せ、コピーを置く (保存)。 */
function addRevision(gist: string, n: number, at: number): void {
  statement(
    "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
  ).run(gist, rev(n), at);
  r2.keys.add(revisionKey(gist, rev(n)));
}

function addRef(gist: string, n: number, sha256: string): void {
  sqlite
    .prepare(
      "INSERT INTO blob_refs (gist_id, revision, sha256, created_at) VALUES (?, ?, ?, 0)"
    )
    .run(gist, rev(n), sha256);
}

function submit(sketchId: string, n: number): void {
  sqlite
    .prepare(
      `INSERT INTO studio_entries
         (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('col', ?, ?, 0, ?, 'entry')`
    )
    .run(sketchId, OWNER, rev(n));
}

function revisions(gist: string): string[] {
  return sqlite
    .prepare(
      "SELECT revision FROM gist_revisions WHERE gist_id = ? ORDER BY revision"
    )
    .all(gist)
    .map((row) => String(row.revision));
}

function gistBlobs(gist: string): string[] {
  return sqlite
    .prepare("SELECT sha256 FROM gist_blobs WHERE gist_id = ? ORDER BY sha256")
    .all(gist)
    .map((row) => String(row.sha256));
}

function refs(gist: string): string[] {
  return sqlite
    .prepare(
      "SELECT revision FROM blob_refs WHERE gist_id = ? ORDER BY revision"
    )
    .all(gist)
    .map((row) => String(row.revision));
}

function hasCopy(gist: string, n: number): boolean {
  return r2.keys.has(revisionKey(gist, rev(n)));
}

/**
 * 消せるのに残っている版 (滞留)。片付けの SQL とは別に、窓関数で数え直す。
 * `now` の片付けが見るべき作品の数と版の数を返す。
 */
function backlog(now = NOW): {
  readonly sketches: number;
  readonly revisions: number;
} {
  const row = sqlite
    .prepare(
      `SELECT COUNT(DISTINCT s.id) AS sketches, COUNT(*) AS revisions
         FROM (SELECT gist_id, revision, created_at,
                      ROW_NUMBER() OVER (PARTITION BY gist_id
                                         ORDER BY created_at DESC, revision DESC) AS newer
                 FROM gist_revisions) r
         JOIN sketches s ON s.gist_id = r.gist_id
        WHERE s.deleted_at IS NULL
          AND (s.gist_deleted_at IS NOT NULL
               OR (r.newer > ? AND (r.created_at < ? OR r.newer > ?)))
          AND r.revision IS NOT s.current_revision
          AND r.revision IS NOT s.published_revision
          AND NOT EXISTS (SELECT 1 FROM studio_entries e
                           WHERE e.sketch_id = s.id
                             AND e.added_revision = r.revision)`
    )
    .get(REVISION_RETENTION, now - DAY, RECENT_RETENTION_LIMIT);
  return {
    sketches: Number(row?.sketches),
    revisions: Number(row?.revisions),
  };
}

/** 回の数が `rounds` で尽きる D1 の予算。 */
const budgetFor = (rounds: number) => STATE_QUERIES + ROUND_QUERIES * rounds;

const limitsWith = (overrides: Partial<RetentionLimits>): RetentionLimits => ({
  ...RETENTION_LIMITS,
  ...overrides,
});

const run = (
  options: { limits?: RetentionLimits; clock?: () => number; now?: number } = {}
) => retainRevisions(db, bucket(), options.now ?? NOW, options);

/** 作品 ID。`prefix` の後ろに 3 桁の番号。ID の順は番号の順。 */
const sketchId = (prefix: string, index: number) =>
  `${prefix}${String(index).padStart(3, "0")}`;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  // スタジオの行は作品・コレクション・利用者を指す (外部キー)。ここでは版の列だけを見る。
  sqlite.exec("PRAGMA foreign_keys = OFF");
  prepared = new Map();
  queries = 0;
  batches = 0;
  failBatchOn = null;
  db = asD1();
  r2 = {
    keys: new Set(),
    failDelete: false,
    failDeleteOn: null,
    deletes: 0,
    sizes: [],
    onDelete: null,
  };
});

describe("最新 N 版の外を片付ける", () => {
  it("N 版ちょうどの作品は何も消さない (見にも行かない)", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION });
    const report = await run();
    expect(report.scanned).toBe(0);
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });

  it("N + 1 版なら、最古の 1 版のコピーと台帳だけを消す", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    const report = await run();
    expect(report.removed).toBe(1);
    expect(revisions("g-a")).not.toContain(rev(0));
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
    expect(hasCopy("g-a", 0)).toBe(false);
    expect(hasCopy("g-a", 1)).toBe(true);
  });

  it("止めた版 (今の版・作品の顔・スタジオに出した版) は N の外でも残す", async () => {
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + 10,
      // 今の版を古い版へ戻した体 (今の版が N の外にある)。
      current: 2,
      published: 1,
    });
    submit("A", 0);
    await run();
    const kept = revisions("g-a");
    expect(kept).toEqual(expect.arrayContaining([rev(0), rev(1), rev(2)]));
    for (let n = 3; n < 10; n += 1) expect(kept).not.toContain(rev(n));
    expect(hasCopy("g-a", 0)).toBe(true);
    expect(hasCopy("g-a", 3)).toBe(false);
  });

  it("消す版の参照は gist_blobs へ写してから消し、残す版の参照は残す", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    addRef("g-a", 0, "cat");
    addRef("g-a", 5, "dog");
    // 0048 の後に古い Worker が書いた体 — `gist_blobs` にまだ無い。
    sqlite.exec("DELETE FROM gist_blobs");

    await run();
    expect(refs("g-a")).toEqual([rev(5)]);
    expect(gistBlobs("g-a")).toEqual(["cat"]);
  });

  it("保存の時刻が同じ版も、SHA の順で 1 つずつ決まる (取りこぼし・消しすぎが無い)", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 2 });
    sqlite.exec("UPDATE gist_revisions SET created_at = 0");
    await run();
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });
});

describe("直近の編集は N 版を超えても残す (#914 / ADR 0914)", () => {
  it("24 時間以内に載った版は、N の外でも残す (見にも行かない)", async () => {
    addSketch({ id: "A", gist: "g-a", count: 720, at: NOW - DAY });
    const report = await run();
    expect(report).toMatchObject({ scanned: 0, removed: 0, wrapped: true });
    expect(revisions("g-a")).toHaveLength(720);
    expect(hasCopy("g-a", 0)).toBe(true);
  });

  it("24 時間を過ぎた版から消え、次の日には N 版に戻る", async () => {
    // rev0〜rev9 だけが 24 時間より前。
    addSketch({ id: "A", gist: "g-a", count: 720, at: NOW - DAY - 10 });
    expect((await run()).removed).toBe(10);
    expect(revisions("g-a")[0]).toBe(rev(10));

    expect((await run({ now: NOW + DAY })).removed).toBe(
      710 - REVISION_RETENTION
    );
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });

  it("24 時間以内でも、作品ごとの上限を超えた分は消す", async () => {
    addSketch({
      id: "A",
      gist: "g-a",
      count: RECENT_RETENTION_LIMIT + 7,
      at: NOW - DAY,
    });
    submit("A", 3);
    expect((await run()).removed).toBe(6);
    expect(revisions("g-a").slice(0, 2)).toEqual([rev(3), rev(7)]);
  });

  it("古い版ばかりなら、最新 N 版は 24 時間を過ぎても残す", async () => {
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + 1,
      at: NOW - 300 * DAY,
    });
    expect((await run()).removed).toBe(1);
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });

  it("凍結した作品では、直近の版も残さない", async () => {
    addSketch({ id: "A", gist: "g-a", count: 5, frozen: true, at: NOW - 100 });
    await run();
    expect(revisions("g-a")).toEqual([rev(4)]);
  });
});

describe("凍結した作品 (ADR 0109 決定 5)", () => {
  it("止めた版だけを残し、gist_blobs を落とす (止めた版の参照は残る)", async () => {
    addSketch({ id: "F", gist: "g-f", count: 5, frozen: true, published: 3 });
    addRef("g-f", 4, "cat");
    addRef("g-f", 0, "dog");
    sqlite.exec(
      "INSERT INTO gist_blobs (gist_id, sha256) VALUES ('g-f', 'cat'), ('g-f', 'dog')"
    );

    await run();
    expect(revisions("g-f")).toEqual([rev(3), rev(4)]);
    expect(gistBlobs("g-f")).toEqual([]);
    expect(refs("g-f")).toEqual([rev(4)]);
    expect(hasCopy("g-f", 0)).toBe(false);
    expect(hasCopy("g-f", 4)).toBe(true);
  });

  it("止めた版しか残っていなくても、gist_blobs が残っていれば落とす", async () => {
    addSketch({ id: "F", gist: "g-f", count: 1, frozen: true });
    sqlite.exec(
      "INSERT INTO gist_blobs (gist_id, sha256) VALUES ('g-f', 'cat')"
    );
    await run();
    expect(gistBlobs("g-f")).toEqual([]);
    expect(revisions("g-f")).toEqual([rev(0)]);
  });

  it("片付け終えた凍結作品は見に行かない", async () => {
    addSketch({ id: "F", gist: "g-f", count: 1, frozen: true });
    expect((await run()).scanned).toBe(0);
  });
});

describe("候補の絞り込み (#799)", () => {
  it("N の外が止めた版だけの作品は見に行かない (周回のたびの空振りが無い)", async () => {
    // スタジオに出した後で 100 回保存した体。N の外は出した版 (rev0) だけ。
    addSketch({ id: "P", gist: "g-p", count: REVISION_RETENTION + 1 });
    submit("P", 0);
    const report = await run();
    expect(report.scanned).toBe(0);
    expect(report.r2Deletes).toBe(0);
    expect(revisions("g-p")).toHaveLength(REVISION_RETENTION + 1);
  });

  it("止めた版だけの作品も、次の保存で止めていない版が N の外へ出たら見に行く", async () => {
    addSketch({ id: "P", gist: "g-p", count: REVISION_RETENTION + 1 });
    submit("P", 0);
    await run();
    addRevision("g-p", REVISION_RETENTION + 1, NOW + 10_000);
    const report = await run();
    expect(report.scanned).toBe(1);
    expect(revisions("g-p")).toContain(rev(0));
    expect(revisions("g-p")).not.toContain(rev(1));
  });

  it("止めた版が外れたら (作品の顔を新しい版へ移したら) 見に行く", async () => {
    addSketch({
      id: "P",
      gist: "g-p",
      count: REVISION_RETENTION + 1,
      published: 0,
    });
    expect((await run()).scanned).toBe(0);
    sqlite.exec(`UPDATE sketches SET published_revision = current_revision`);
    expect((await run()).removed).toBe(1);
    expect(hasCopy("g-p", 0)).toBe(false);
  });
});

describe("まとめて受け取った版 (#913 / ADR 0913)", () => {
  /** `from` から `to` までの版を 1 つの組に置き直す。 */
  function packUp(gist: string, from: number, to: number): void {
    for (let n = from; n <= to; n += 1) {
      r2.keys.delete(revisionKey(gist, rev(n)));
      statement(
        "UPDATE gist_revisions SET pack = ? WHERE gist_id = ? AND revision = ?"
      ).run(rev(to), gist, rev(n));
    }
    r2.keys.add(packKey(gist, rev(to)));
  }
  const numbers = (gist: string) =>
    revisions(gist).map((revision) => Number(revision.slice(3)));
  /** 台帳に残る版のうち、中身を読めないもの。 */
  const unreadable = (gist: string) =>
    sqlite
      .prepare("SELECT revision, pack FROM gist_revisions WHERE gist_id = ?")
      .all(gist)
      .filter(
        ({ revision, pack }) =>
          !r2.keys.has(
            pack === null
              ? revisionKey(gist, String(revision))
              : packKey(gist, String(pack))
          )
      );

  it("組の最後の版が N 版の外に出るまで、組の全部を残す", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 5 });
    packUp("g-a", 0, 5);
    expect(await run()).toMatchObject({ scanned: 0, removed: 0 });

    addRevision("g-a", 900, NOW + 900);
    expect(await run()).toMatchObject({ scanned: 1, removed: 6 });
    expect(numbers("g-a")[0]).toBe(6);
    expect(r2.keys.has(packKey("g-a", rev(5)))).toBe(false);
  });

  it("組の途中の版が止めた版なら、組の全部を残す", async () => {
    const count = REVISION_RETENTION + 60;
    addSketch({ id: "A", gist: "g-a", count, published: 14 });
    for (let from = 0; from < 60; from += 6) packUp("g-a", from, from + 5);
    submit("A", 21);
    sqlite
      .prepare(
        `INSERT INTO gist_outbox
           (gist_id, revision, parent, author_login, committed_at, extras)
         VALUES ('g-a', ?, ?, 'a', 0, '{}')`
      )
      // 組の前の方は、もう Gist に届いている。
      .run(rev(35), rev(34));
    await run();
    const kept = numbers("g-a").filter((n) => n < 60);
    expect(kept).toEqual([
      ...[12, 13, 14, 15, 16, 17],
      ...[18, 19, 20, 21, 22, 23],
      ...[30, 31, 32, 33, 34, 35],
    ]);
    expect(unreadable("g-a")).toEqual([]);
    expect(await run()).toMatchObject({ scanned: 0 });
  });

  it("凍結した作品でも、止めた版の組は残す", async () => {
    addSketch({ id: "A", gist: "g-a", count: 18, current: 17, frozen: true });
    packUp("g-a", 0, 5);
    packUp("g-a", 6, 11);
    packUp("g-a", 12, 17);
    submit("A", 8);
    await run();
    expect(numbers("g-a")).toEqual([
      6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
    expect(unreadable("g-a")).toEqual([]);
  });

  it("どんな組み方・止め方・途中の失敗でも、残る版は決まりどおりで、どれも読める", async () => {
    let state = 913;
    const pick = (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
    for (let round = 0; round < 60; round += 1) {
      const gist = `g-${round}`;
      const id = sketchId("S", round);
      const count = REVISION_RETENTION + pick(60);
      const frozen = pick(4) === 0;
      const published = pick(count);
      const submitted = pick(count);
      // 24 時間以内に載った版が N を超えることもある (#914)。`recent` 番より新しい版がそれに当たる。
      const recent = pick(2) === 0 ? count : pick(count);
      const at = NOW - DAY - recent;
      addSketch({ id, gist, count, published, frozen, at });
      submit(id, submitted);
      const groups: number[][] = [];
      for (let from = 0; from < count;) {
        const to = Math.min(count - 1, from + pick(9));
        if (to > from) packUp(gist, from, to);
        groups.push(
          Array.from({ length: to - from + 1 }, (_, index) => from + index)
        );
        from = to + 1;
      }
      const expected = groups
        .filter(
          (group) =>
            (!frozen &&
              group.at(-1)! >= Math.min(count - REVISION_RETENTION, recent)) ||
            [count - 1, published, submitted].some((n) => group.includes(n))
        )
        .flat();

      // 1 回に消せる数を小さくして組の途中で切り、R2 と D1 も時々失敗させる。
      const limits = limitsWith({ revisionLimit: 1 + pick(12) });
      r2.failDeleteOn = pick(3) === 0 ? r2.deletes + 1 + pick(4) : null;
      failBatchOn = pick(3) === 0 ? batches + 1 + pick(4) : null;
      const [failingBatch, before] = [failBatchOn !== null, numbers(gist)];
      // 続きの位置を書く所で失敗すると、起動ごと投げる。
      await run({ limits }).catch(() => undefined);
      // 台帳の失敗は R2 を消した後に起きる。残った行はもう消す版と決まっていて、次で消える。
      if (!failingBatch) expect(unreadable(gist)).toEqual([]);
      else expect(before.length).toBeGreaterThanOrEqual(numbers(gist).length);
      r2.failDeleteOn = null;
      failBatchOn = null;
      for (let again = 0; again < 6; again += 1) await run({ limits });

      expect(numbers(gist)).toEqual(expected);
      expect(unreadable(gist)).toEqual([]);
      expect(
        [...r2.keys].filter((key) => key.startsWith(`gists/${gist}/`))
      ).toHaveLength(
        groups.filter((group) => expected.includes(group[0]!)).length
      );
    }
  });
});

describe("順序と上限", () => {
  it("R2 で失敗したら台帳を触らず、次の起動がやり直す (R2 → D1 の順)", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    r2.failDelete = true;
    const report = await run();
    expect(report.failed).toBe(true);
    expect(report.stoppedBy).toBe("failure");
    expect(revisions("g-a")).toContain(rev(0));

    r2.failDelete = false;
    expect((await run()).removed).toBe(1);
    expect(revisions("g-a")).not.toContain(rev(0));
  });

  it("削除した作品 (tombstone) は見に行かない", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    sqlite.exec("UPDATE sketches SET deleted_at = 1");
    expect((await run()).scanned).toBe(0);
  });

  it("1 作品の消す版が 1 回の上限 (900 版) を超えても、同じ起動の次の回が続ける", async () => {
    const { revisionLimit } = RETENTION_LIMITS;
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + revisionLimit * 2 + 5,
    });
    addSketch({ id: "B", gist: "g-b", count: REVISION_RETENTION + 1 });

    const report = await run();
    expect(report.removed).toBe(revisionLimit * 2 + 5 + 1);
    expect(report.wrapped).toBe(true);
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
    expect(revisions("g-b")).toHaveLength(REVISION_RETENTION);
    // R2 の 1 回の削除は 1,000 件に収まる。
    expect(Math.max(...r2.sizes)).toBeLessThanOrEqual(revisionLimit);
    expect(r2.sizes).toHaveLength(3);
  });

  it("予算で止めた作品は、次の起動が同じ作品から続ける (飛ばさない)", async () => {
    const limits = limitsWith({ queryBudget: budgetFor(1) });
    const { revisionLimit } = limits;
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + revisionLimit + 5,
    });
    for (let index = 0; index < 60; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }

    const first = await run({ limits });
    expect(first.stoppedBy).toBe("queries");
    expect(first.removed).toBe(revisionLimit);
    expect(first.scanned).toBe(0);
    expect(revisions("g-S000")).toContain(rev(0));

    const second = await run({ limits });
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
    // A の残り 5 版と、同じ束の S000〜S048 の 1 版ずつ。
    expect(second.removed).toBe(5 + RETENTION_LIMITS.pageSize - 1);
  });

  it("50 作品を超えても、1 起動で最後まで片付けて先頭へ戻る", async () => {
    for (let index = 0; index < 120; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 2 });
    }
    const report = await run();
    expect(report.scanned).toBe(120);
    expect(report.cleaned).toBe(120);
    expect(report.removed).toBe(240);
    expect(report.wrapped).toBe(true);
    expect(backlog().revisions).toBe(0);
  });

  it("予算が尽きたら次の起動は続きから。最後まで見たら先頭へ戻る", async () => {
    const limits = limitsWith({ queryBudget: budgetFor(1), pageSize: 10 });
    for (let index = 0; index < 25; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }
    const scanned: number[] = [];
    const wrapped: boolean[] = [];
    for (let day = 0; day < 4; day += 1) {
      const report = await run({ limits });
      scanned.push(report.scanned);
      wrapped.push(report.wrapped);
    }
    // 4 回目は先頭から始めて、片付ける作品が無いので最後まで見たことになる。
    expect(scanned).toEqual([10, 10, 5, 0]);
    expect(wrapped).toEqual([false, false, true, true]);
    expect(backlog().revisions).toBe(0);
  });

  it("1 起動の D1 のクエリ数は予算 (100) に、R2 の削除は回の数に収まる (ADR 0047)", async () => {
    const maxRounds = Math.floor(
      (RETENTION_LIMITS.queryBudget - STATE_QUERIES) / ROUND_QUERIES
    );
    // 1 回で見終える作品は pageSize まで。予算で入れる回の数より 1 回分多く仕込み、予算が
    // 無ければもう 1 回分の束が残るようにする (止まる理由が予算だけになる)。1 作品が N 版を
    // 超える行を持つので、件数は上限から決めて仕込みを要る分に留める (#936)。
    const sketches = (maxRounds + 1) * RETENTION_LIMITS.pageSize;
    sqlite.exec("BEGIN");
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 3_000 });
    for (let index = 0; index < sketches; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 3 });
    }
    sqlite.exec("COMMIT");
    queries = 0;
    const report = await run();
    expect(report.stoppedBy).toBe("queries");
    expect(queries).toBeLessThanOrEqual(RETENTION_LIMITS.queryBudget);
    expect(report.queries).toBe(queries);
    expect(report.rounds).toBe(maxRounds);
    expect(r2.deletes).toBeLessThanOrEqual(maxRounds);
    expect(Math.max(...r2.sizes)).toBeLessThanOrEqual(
      RETENTION_LIMITS.revisionLimit
    );
  });

  it("実時間の目安を過ぎたら、次の回に入らない", async () => {
    for (let index = 0; index < 3; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }
    // R2 の削除のたびに目安の時間が過ぎる時計。
    let time = 0;
    r2.onDelete = () => {
      time += RETENTION_LIMITS.timeBudgetMs;
    };
    const clock = () => time;
    const report = await run({
      limits: limitsWith({ pageSize: 1 }),
      clock,
    });
    expect(report.stoppedBy).toBe("time");
    expect(report.scanned).toBe(1);
    expect(report.wrapped).toBe(false);
  });

  it("周回にかかった時間を測る (始まりより前に消せるようになった版は、その周回で片付く)", async () => {
    const limits = limitsWith({ queryBudget: budgetFor(1), pageSize: 1 });
    for (let index = 0; index < 2; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }
    const first = await run({ limits, now: NOW });
    expect(first.lapMs).toBe(0);
    const second = await run({ limits, now: NOW + DAY });
    expect(second.lapMs).toBe(DAY);
    const third = await run({ limits, now: NOW + 2 * DAY });
    expect(third.wrapped).toBe(true);
    expect(third.lapMs).toBe(2 * DAY);
    // 次の起動は新しい周回。
    expect((await run({ limits, now: NOW + 3 * DAY })).lapMs).toBe(0);
  });
});

describe("途中失敗からの再開 (#799)", () => {
  const limits = limitsWith({ pageSize: 5 });

  function addMany(count: number): void {
    for (let index = 0; index < count; index += 1) {
      const id = sketchId("S", index);
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 2 });
    }
  }

  it("2 回目の R2 の削除で失敗したら、1 回目の分は片付き、次の起動が 2 回目から続ける", async () => {
    addMany(12);
    r2.failDeleteOn = 2;
    const first = await run({ limits });
    expect(first.failed).toBe(true);
    expect(first.scanned).toBe(5);
    expect(revisions("g-S004")).toHaveLength(REVISION_RETENTION);
    expect(revisions("g-S005")).toHaveLength(REVISION_RETENTION + 2);

    const second = await run({ limits });
    expect(second.failed).toBe(false);
    expect(second.scanned).toBe(7);
    expect(second.wrapped).toBe(true);
    expect(backlog().revisions).toBe(0);
  });

  it("R2 を消した後の台帳の batch で失敗しても、次の起動が台帳を消し直す", async () => {
    addMany(3);
    failBatchOn = 1;
    const first = await run({ limits });
    expect(first.failed).toBe(true);
    // コピーは消えたが台帳は残っている。
    expect(hasCopy("g-S000", 0)).toBe(false);
    expect(revisions("g-S000")).toContain(rev(0));

    const second = await run({ limits });
    expect(second.failed).toBe(false);
    expect(revisions("g-S000")).not.toContain(rev(0));
    expect(backlog().revisions).toBe(0);
  });
});

describe("片付けの最中の保存 (#799)", () => {
  it("消す版を選んだ後に保存が来ても、新しい版を消さず、押し出された版は次の起動が片付ける", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 5 });
    const saved = REVISION_RETENTION + 5;
    r2.onDelete = () => {
      r2.onDelete = null;
      addRevision("g-a", saved, NOW + 10_000);
    };

    const first = await run();
    expect(first.removed).toBe(5);
    expect(revisions("g-a")).toContain(rev(saved));
    expect(hasCopy("g-a", saved)).toBe(true);
    // 保存で 1 版が N の外へ出た。
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION + 1);

    const second = await run();
    expect(second.removed).toBe(1);
    expect(revisions("g-a")).not.toContain(rev(5));
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });
});

/**
 * 片付けた版の月をプロフィールの年表に残す (#748)。
 *
 * 年表の「手を入れた月」は版の保存時刻から作る。片付けで台帳の行が消えても、その版を
 * 保存した月は「作品 × 月」の印 (`gist_save_months`) に写って残る。
 */
describe("片付けた版の月を年表に残す (#748)", () => {
  /** 東京の暦日の時刻 (UTC のミリ秒)。 */
  const tokyo = (iso: string) => Date.parse(`${iso}+09:00`);
  /** 年表の「今日」。NOW (2027-01-15) と同じ日。 */
  const TODAY = tokyoDate(NOW);

  function setSavedAt(gist: string, n: number, at: number): void {
    sqlite
      .prepare(
        "UPDATE gist_revisions SET created_at = ? WHERE gist_id = ? AND revision = ?"
      )
      .run(at, gist, rev(n));
  }

  function marks(gist: string): { month: string; at: number }[] {
    return sqlite
      .prepare(
        "SELECT month, last_saved_at FROM gist_save_months WHERE gist_id = ? ORDER BY month"
      )
      .all(gist)
      .map((row) => ({
        month: String(row.month),
        at: Number(row.last_saved_at),
      }));
  }

  beforeEach(() => {
    sqlite
      .prepare(
        "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, 'author', NULL, 0, 0)"
      )
      .run(OWNER);
  });

  it("100 版を超えて古い版が片付いた作品でも、その版を保存した月は手を入れた月に残る", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 2 });
    setSavedAt("g-a", 0, tokyo("2026-11-10T12:00:00"));
    setSavedAt("g-a", 1, tokyo("2026-12-05T12:00:00"));

    await run();
    expect(revisions("g-a")).not.toContain(rev(1));

    const entries = await listTimelineSketchesByOwner(
      db,
      OWNER,
      tokyoDayStartMs(timelineStartDate(TODAY))
    );
    const timeline = buildActivityTimeline(entries, TODAY);
    const revisedIn = (key: string) =>
      timeline.months.find(
        (month) =>
          `${month.year}-${String(month.month).padStart(2, "0")}` === key
      )?.revisedCount;
    expect(revisedIn("2026-11")).toBe(1);
    expect(revisedIn("2026-12")).toBe(1);
    expect(revisedIn("2027-01")).toBe(1);
  });

  it("N 版ちょうどなら片付けないので、印も書かない", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION });
    await run();
    expect(marks("g-a")).toEqual([]);
  });

  it("月は東京の暦で切る (UTC 15:00 の前と後は別の月)", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 2 });
    const lastOfNovember = Date.parse("2026-11-30T14:59:59.999Z");
    const firstOfDecember = Date.parse("2026-11-30T15:00:00.000Z");
    setSavedAt("g-a", 0, lastOfNovember);
    setSavedAt("g-a", 1, firstOfDecember);

    await run();
    expect(marks("g-a")).toEqual([
      { month: "2026-11", at: lastOfNovember },
      { month: "2026-12", at: firstOfDecember },
    ]);
  });

  it("同じ月の版を別の起動で片付けても、印はその月の最後の保存を持つ", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    setSavedAt("g-a", 0, tokyo("2026-11-03T12:00:00"));
    setSavedAt("g-a", 1, tokyo("2026-11-20T12:00:00"));
    await run();
    expect(marks("g-a")).toEqual([
      { month: "2026-11", at: tokyo("2026-11-03T12:00:00") },
    ]);

    // 版が 1 つ増えて、rev1 も N の外へ出る。
    sqlite
      .prepare(
        "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES ('g-a', 'rev9999', ?)"
      )
      .run(NOW + 10_000);
    await run();
    expect(revisions("g-a")).not.toContain(rev(1));
    expect(marks("g-a")).toEqual([
      { month: "2026-11", at: tokyo("2026-11-20T12:00:00") },
    ]);
  });

  it("凍結した作品の片付けた版も月を写す", async () => {
    addSketch({ id: "A", gist: "g-a", count: 3, frozen: true });
    setSavedAt("g-a", 0, tokyo("2026-10-01T12:00:00"));
    await run();
    expect(revisions("g-a")).toEqual([rev(2)]);
    expect(marks("g-a").map((mark) => mark.month)).toContain("2026-10");
  });
});

/**
 * 想定する流入量で滞留が解消するか (#799 の完了条件)。合成データで、片付けの本物の SQL を
 * 日ごとに回す。
 *
 * 本番の上限 (1 起動 32 回・1 回 50 作品・900 版) のままでは作品の数が大きすぎて遅いので、
 * 回の形は変えずに上限だけを縮める (1 起動 4 回・1 回 5 作品・30 版 → 1 日 20 作品・120 版)。
 * 流入は「N を超えた新しい作品」と「N を超えた作品への保存」、それに N の外が止めた版だけの
 * 作品 (#700 の足切りでは周回のたびに候補に残った作品) を混ぜる。決まった種の擬似乱数で
 * 毎回同じ流入にする。
 */
describe("合成データで滞留の推移を見る (#799)", () => {
  const limits = limitsWith({
    queryBudget: budgetFor(4),
    pageSize: 5,
    revisionLimit: 30,
    timeBudgetMs: Number.POSITIVE_INFINITY,
  });

  /** 決まった種の擬似乱数 (線形合同法)。0 以上 1 未満。 */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
  }

  interface Inflow {
    /** 1 日に N を超える新しい作品の数。 */
    readonly newSketches: number;
    /** 新しい作品が N の外に持つ版の数の上限 (1 からこの数まで)。 */
    readonly maxExpired: number;
    /** 1 日に保存される、N を超えた作品の数 (1 作品 1 版)。 */
    readonly saves: number;
    /** 1 日に増える、N の外が止めた版だけの作品の数。 */
    readonly pinnedOnly: number;
  }

  interface Day {
    readonly sketches: number;
    readonly revisions: number;
    readonly scanned: number;
    readonly queries: number;
    readonly wrapped: boolean;
  }

  async function simulate(inflow: Inflow, days: number): Promise<Day[]> {
    const next = random(799);
    const tops = new Map<string, number>();
    let serial = 0;
    const create = (expired: number, pinned: boolean, at: number) => {
      const id = `S${String(serial).padStart(5, "0")}`;
      serial += 1;
      const count = REVISION_RETENTION + expired;
      addSketch({ id, gist: `g-${id}`, count, at });
      if (pinned) submit(id, 0);
      tops.set(id, count - 1);
    };

    // 初日の滞留: 消す版が 20 ずつ残る 30 作品と、300 版残る 1 作品。
    sqlite.exec("BEGIN");
    create(300, false, OLD);
    for (let index = 0; index < 30; index += 1) create(20, false, OLD);
    sqlite.exec("COMMIT");

    const trajectory: Day[] = [];
    for (let day = 0; day < days; day += 1) {
      // その日の片付けで消せるようになる分 (前の日に保存された版 — #914)。
      const now = NOW + (day - 1) * DAY;
      const cron = now + DAY + DAY / 2;
      sqlite.exec("BEGIN");
      for (let index = 0; index < inflow.newSketches; index += 1) {
        create(1 + Math.floor(next() * inflow.maxExpired), false, now);
      }
      for (let index = 0; index < inflow.pinnedOnly; index += 1) {
        create(1, true, now);
      }
      const ids = [...tops.keys()];
      for (let index = 0; index < inflow.saves; index += 1) {
        const id = ids[Math.floor(next() * ids.length)];
        if (id === undefined) continue;
        const top = (tops.get(id) ?? 0) + 1;
        tops.set(id, top);
        addRevision(`g-${id}`, top, now + 1_000 + index);
        sqlite
          .prepare("UPDATE sketches SET current_revision = ? WHERE id = ?")
          .run(rev(top), id);
      }
      sqlite.exec("COMMIT");

      queries = 0;
      const report = await run({ limits, now: cron });
      trajectory.push({
        ...backlog(cron),
        scanned: report.scanned,
        queries,
        wrapped: report.wrapped,
      });
    }
    return trajectory;
  }

  it("1 日の容量を下回る流入なら、初日の滞留が解け、以後は毎日 0 に戻る", async () => {
    // 流入は 1 日最大 3 × 8 + 6 = 30 版・9 作品。容量 (120 版・20 作品) の内。
    const days = await simulate(
      { newSketches: 3, maxExpired: 8, saves: 6, pinnedOnly: 2 },
      30
    );
    const drained = days.findIndex((day) => day.revisions === 0);
    expect(drained).toBeGreaterThanOrEqual(0);
    expect(drained).toBeLessThanOrEqual(14);
    for (const day of days.slice(drained)) {
      expect(day.revisions).toBe(0);
      // 毎日 1 周を終える = 最古の未処理分は 1 日より古くならない。
      expect(day.wrapped).toBe(true);
    }
    for (const day of days.slice(drained + 1)) {
      // 止めた版だけの作品 (30 日で 60 作品) は見に行かない。見るのはその日に消せる版が
      // できた作品だけ (新しい作品 3 + 保存された作品 6 以下)。
      expect(day.scanned).toBeLessThanOrEqual(3 + 6);
    }
    // 解けるまでの間も滞留は減り続ける。
    for (let day = 1; day <= drained; day += 1) {
      expect(days[day]?.revisions).toBeLessThan(days[day - 1]?.revisions ?? 0);
    }
    for (const day of days) {
      expect(day.queries).toBeLessThanOrEqual(limits.queryBudget);
    }
  });

  it("容量を上回る流入なら滞留が伸び続ける (見積もりの検算 — 容量の外では解けない)", async () => {
    // 新しい作品だけで 1 日 25 作品・平均 200 版。容量 (20 作品・120 版) を超える。
    const days = await simulate(
      { newSketches: 25, maxExpired: 15, saves: 0, pinnedOnly: 0 },
      10
    );
    expect(days.at(-1)?.sketches).toBeGreaterThan(days[0]?.sketches ?? 0);
    expect(days.every((day) => !day.wrapped)).toBe(true);
  });
});
