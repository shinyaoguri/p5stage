/**
 * 作品ごとに最新 N 版と止めた版だけを残す片付け (#700 / ADR 0109 決定 2・5)。
 *
 * SQL の中にある性質なので、Node 同梱の SQLite に実際のマイグレーションをすべて当てて、
 * 本物の文を流して確かめる (`gist-blobs.test.ts` と同じ形)。R2 は偽物。約束は次のとおり。
 *
 * - 台帳の新しい方から N 版は残す。N ちょうどなら何も消さない
 * - 止めた版 (今の版・作品の顔・スタジオに出した版) は N の外でも残す
 * - 消す版の `blob_refs` は `gist_blobs` へ写してから消す
 * - 凍結した作品は止めた版だけを残し、`gist_blobs` を落とす
 * - 消す順は R2 → D1。R2 で失敗したら台帳を触らない
 * - 1 起動の上限で止まり、次の起動が続きから再開する
 * - 1 起動の D1 のクエリ数は ADR 0047 の見積もりに収まる
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  REVISION_LIMIT,
  retainRevisions,
  SKETCH_LIMIT,
} from "../src/lib/sketches/revision-retention";
import { revisionKey } from "../src/lib/sketches/revision-store";
import { REVISION_RETENTION } from "../src/lib/sketches/revision-view";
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
let db: D1Database;
/** D1 へ送ったクエリの数 (batch は 1 と数える — ADR 0047)。 */
let queries: number;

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
  deletes: number;
}

let r2: FakeBucket;

function bucket(): R2Bucket {
  return {
    delete: (keys: string | string[]) => {
      r2.deletes += 1;
      if (r2.failDelete) return Promise.reject(new Error("R2 の不調"));
      for (const key of Array.isArray(keys) ? keys : [keys])
        r2.keys.delete(key);
      return Promise.resolve();
    },
  } as unknown as R2Bucket;
}

const OWNER = 7;
const NOW = 1_800_000_000_000;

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
}

function addSketch(setup: SketchSetup): void {
  const current = setup.current ?? setup.count - 1;
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, published_revision, gist_deleted_at)
       VALUES (?, ?, ?, 'sketch', 'public', 0, 0, ?, ?, ?)`
    )
    .run(
      setup.id,
      OWNER,
      setup.gist,
      rev(current),
      rev(setup.published ?? current),
      setup.frozen === true ? NOW : null
    );
  for (let n = 0; n < setup.count; n += 1) {
    sqlite
      .prepare(
        "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
      )
      .run(setup.gist, rev(n), NOW + n);
    r2.keys.add(revisionKey(setup.gist, rev(n)));
  }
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

const run = () => retainRevisions(db, bucket(), NOW);

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  // スタジオの行は作品・コレクション・利用者を指す (外部キー)。ここでは版の列だけを見る。
  sqlite.exec("PRAGMA foreign_keys = OFF");
  queries = 0;
  db = asD1();
  r2 = { keys: new Set(), failDelete: false, deletes: 0 };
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

describe("順序と上限", () => {
  it("R2 で失敗したら台帳を触らない (R2 → D1 の順)", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    r2.failDelete = true;
    const report = await run();
    expect(report.failed).toBe(1);
    expect(revisions("g-a")).toContain(rev(0));
  });

  it("削除した作品 (tombstone) は見に行かない", async () => {
    addSketch({ id: "A", gist: "g-a", count: REVISION_RETENTION + 1 });
    sqlite.exec("UPDATE sketches SET deleted_at = 1");
    expect((await run()).scanned).toBe(0);
  });

  it("1 作品の版が上限を超えたら、次の起動が同じ作品から続ける", async () => {
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + REVISION_LIMIT + 5,
    });
    addSketch({ id: "B", gist: "g-b", count: REVISION_RETENTION + 1 });

    const first = await run();
    expect(first.removed).toBe(REVISION_LIMIT);
    // 上限で止まったので、後ろの作品にはまだ行かない。
    expect(revisions("g-b")).toContain(rev(0));

    const second = await run();
    expect(second.removed).toBe(5 + 1);
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
    expect(revisions("g-b")).toHaveLength(REVISION_RETENTION);
    expect(second.wrapped).toBe(true);
  });

  it("上限で止めた作品を、後ろに作品が続いていても飛ばさない", async () => {
    addSketch({
      id: "A",
      gist: "g-a",
      count: REVISION_RETENTION + REVISION_LIMIT + 5,
    });
    for (let index = 0; index < SKETCH_LIMIT; index += 1) {
      const id = `S${String(index).padStart(3, "0")}`;
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }

    await run();
    await run();
    expect(revisions("g-a")).toHaveLength(REVISION_RETENTION);
  });

  it("作品の数の上限まで見たら、次の起動は続きから。最後まで見たら先頭へ戻る", async () => {
    for (let index = 0; index <= SKETCH_LIMIT; index += 1) {
      const id = `S${String(index).padStart(3, "0")}`;
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 1 });
    }
    const first = await run();
    expect(first.scanned).toBe(SKETCH_LIMIT);
    expect(first.wrapped).toBe(false);

    const second = await run();
    expect(second.scanned).toBe(1);
    expect(second.wrapped).toBe(true);
  });

  it("1 起動の D1 のクエリ数は見積もり (1 + 1 + 2 × 作品数 + 1) に収まる (ADR 0047)", async () => {
    for (let index = 0; index < SKETCH_LIMIT; index += 1) {
      const id = `S${String(index).padStart(3, "0")}`;
      addSketch({ id, gist: `g-${id}`, count: REVISION_RETENTION + 3 });
    }
    queries = 0;
    await run();
    expect(queries).toBeLessThanOrEqual(3 + 2 * SKETCH_LIMIT);
    expect(r2.deletes).toBe(SKETCH_LIMIT);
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
