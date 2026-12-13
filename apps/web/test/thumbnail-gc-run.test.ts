/**
 * 古い版のサムネイルの回収を、置き換えの印で見に行く (#800 / ADR 0134)。
 *
 * 印 (`sketches.thumbnail_superseded_at`) は SQL の中にある性質なので、Node 同梱の SQLite に
 * 実際のマイグレーションを当てて本物の文を流す (`revision-retention.test.ts` と同じ形)。R2 は偽物。
 *
 * 約束は次のとおり。
 *
 * - 置き換えのあった作品 (印が猶予を過ぎた作品) だけを一覧する。回収を済ませた作品は見ない
 * - 猶予の境界を含む。1ms 足りない作品は一覧もしない
 * - 1 起動の上限 (作品の数・一覧の回数) を超えた分は、印の古い順に次の起動へ回る
 * - 1 作品のサムネイルが 2 ページを超えても 1 回で見終える。1 作品の上限で打ち切ったら、
 *   次の起動が続きを消す
 * - 一覧・削除・印の書き戻しに失敗しても、印が残って次の起動がやり直す
 * - 今の 1 枚と作品の顔の 1 枚 (静止画・動画それぞれ) は消さない
 * - 合成データで何十日も回して、期限の来た画像の滞留が減り続けることを、作品を ID の順に
 *   一巡する前の方式 (ADR 0036) と比べて確かめる
 */

import { readdirSync, readFileSync } from "node:fs";
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementSync,
} from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { sealEdit } from "../src/lib/sketches/seal";
import {
  deleteSketch,
  setMotionThumbnail,
  setThumbnailRevision,
} from "../src/lib/sketches/store";
import { motionKey, thumbnailKey } from "../src/lib/sketches/thumbnail";
import {
  collectThumbnails,
  THUMBNAIL_GC_LIMITS,
  type ThumbnailGcLimits,
} from "../src/lib/sketches/thumbnail-gc";
import {
  planSketchThumbnailGc,
  SKETCH_LIMIT,
  type StoredObject,
  THUMBNAIL_GC_GRACE_DAYS,
} from "../src/lib/sketches/thumbnail-gc-plan";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
/** 印を足したマイグレーション。合成データは、これより前の形に入れてから当てる。 */
const MARK_MIGRATION = 58;

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = THUMBNAIL_GC_GRACE_DAYS * DAY_MS;
const T0 = 1_800_000_000_000;
const OWNER = 7;
const WEBM = "video/webm" as const;

// ---------------------------------------------------------------------------
// 偽の D1 と R2
// ---------------------------------------------------------------------------

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

let sqlite: DatabaseSync;
let db: D1Database;
/** D1 へ送ったクエリの数 (batch は 1 と数える — ADR 0047)。 */
let queries: number;
/** 次の batch を失敗させる。 */
let failBatch: boolean;

function asD1(): D1Database {
  // 合成データは文を何十万回も流すので、準備した文を使い回す。
  const prepared = new Map<string, StatementSync>();
  const prepare = (sql: string): StatementSync => {
    let found = prepared.get(sql);
    if (found === undefined) {
      found = sqlite.prepare(sql);
      prepared.set(sql, found);
    }
    return found;
  };
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => {
      queries += 1;
      return Promise.resolve({ results: prepare(sql).all(...args) });
    },
    first: () => {
      queries += 1;
      return Promise.resolve(prepare(sql).get(...args) ?? null);
    },
    run: () => {
      queries += 1;
      const info = prepare(sql).run(...args);
      return Promise.resolve({ meta: { changes: Number(info.changes) } });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Statement[]) => {
      queries += 1;
      if (failBatch) {
        failBatch = false;
        return Promise.reject(new Error("D1 の不調"));
      }
      sqlite.exec("BEGIN");
      try {
        // D1 の batch の結果の形 (`results` と `meta.changes`) に合わせる。
        const results = statements.map(({ sql, args }) => {
          const prepared = prepare(sql);
          if (/^\s*SELECT/i.test(sql)) {
            return { results: prepared.all(...args), meta: { changes: 0 } };
          }
          const info = prepared.run(...args);
          return { results: [], meta: { changes: Number(info.changes) } };
        });
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

interface FakeObject {
  readonly key: string;
  readonly uploaded: number;
  readonly size: number;
}

/** 偽の R2。作品ごとにキーを持ち、一覧はキーの順に 1000 件ずつ返す (本物と同じ)。 */
class FakeBucket {
  readonly bySketch = new Map<string, Map<string, FakeObject>>();
  lists = 0;
  deletes = 0;
  readonly failList = new Set<string>();
  readonly failDelete = new Set<string>();
  /** 一覧の直後に呼ぶ (競合を差し込む)。 */
  onList: ((sketchId: string) => Promise<void>) | null = null;
  /** 消す直前に呼ぶ (消してよいものかを確かめる)。 */
  onDelete: ((keys: readonly string[]) => Promise<void>) | null = null;

  put(object: FakeObject): void {
    const sketchId = object.key.split("/")[1]!;
    let objects = this.bySketch.get(sketchId);
    if (objects === undefined) {
      objects = new Map();
      this.bySketch.set(sketchId, objects);
    }
    objects.set(object.key, object);
  }

  has(key: string): boolean {
    return this.bySketch.get(key.split("/")[1]!)?.has(key) ?? false;
  }

  count(sketchId: string): number {
    return this.bySketch.get(sketchId)?.size ?? 0;
  }

  asR2(): R2Bucket {
    return {
      list: async (options: {
        prefix: string;
        limit: number;
        cursor?: string;
      }) => {
        this.lists += 1;
        const sketchId = options.prefix.split("/")[1]!;
        if (this.failList.has(sketchId)) throw new Error("R2 の不調");
        const keys = [...(this.bySketch.get(sketchId)?.keys() ?? [])].sort();
        const start = options.cursor === undefined ? 0 : Number(options.cursor);
        const end = start + options.limit;
        const objects = keys.slice(start, end).map((key) => {
          const object = this.bySketch.get(sketchId)!.get(key)!;
          return {
            key,
            uploaded: new Date(object.uploaded),
            size: object.size,
          };
        });
        await this.onList?.(sketchId);
        return end < keys.length
          ? { objects, truncated: true, cursor: String(end) }
          : { objects, truncated: false };
      },
      delete: async (keys: string | string[]) => {
        this.deletes += 1;
        const list = Array.isArray(keys) ? keys : [keys];
        const sketchId = list[0]?.split("/")[1] ?? "";
        if (this.failDelete.has(sketchId)) throw new Error("R2 の不調");
        await this.onDelete?.(list);
        for (const key of list) {
          this.bySketch.get(key.split("/")[1]!)?.delete(key);
        }
      },
    } as unknown as R2Bucket;
  }
}

function applyMigrations(include: (n: number) => boolean): void {
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    if (include(Number(name.slice(0, 4)))) {
      sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
  }
}

function freshDatabase(include: (n: number) => boolean = () => true): void {
  sqlite = new DatabaseSync(":memory:");
  applyMigrations(include);
  // 作品の行は利用者を指す (外部キー)。ここでは作品の列だけを見る。
  sqlite.exec("PRAGMA foreign_keys = OFF");
  queries = 0;
  failBatch = false;
  db = asD1();
}

// ---------------------------------------------------------------------------
// 作品と保存
// ---------------------------------------------------------------------------

/** 版の SHA (16 進 40 桁)。 */
let revisionSerial = 0;
function nextRevision(): string {
  revisionSerial += 1;
  return revisionSerial.toString(16).padStart(40, "0");
}

const STILL_BYTES = 40_000;
const MOTION_BYTES = 400_000;

function insertSketch(id: string): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at)
       VALUES (?, ?, ?, 'sketch', 'public', 0, 0)`
    )
    .run(id, OWNER, `gist-${id}`);
}

/**
 * 保存を 1 回。版を進め、静止画 (と動画) を R2 に置いてから記す (受け取りの経路と同じ順)。
 * 区切らないので、作品の顔は区切りまで動かない。
 */
async function save(
  buckets: readonly FakeBucket[],
  id: string,
  at: number,
  options: { readonly motion?: boolean } = {}
): Promise<string> {
  const revision = nextRevision();
  sqlite
    .prepare("UPDATE sketches SET current_revision = ? WHERE id = ?")
    .run(revision, id);
  for (const bucket of buckets) {
    bucket.put({
      key: thumbnailKey(id, revision),
      uploaded: at,
      size: STILL_BYTES,
    });
  }
  await setThumbnailRevision(db, id, OWNER, revision, null, at);
  if (options.motion === true) {
    const ref = { revision, mime: WEBM };
    for (const bucket of buckets) {
      bucket.put({
        key: motionKey(id, ref),
        uploaded: at + 1,
        size: MOTION_BYTES,
      });
    }
    await setMotionThumbnail(db, id, OWNER, ref, at + 1);
  }
  return revision;
}

/** 保存して、すぐ区切る (作品の顔もこの版になる)。 */
async function saveAndSeal(
  buckets: readonly FakeBucket[],
  id: string,
  at: number,
  options: { readonly motion?: boolean } = {}
): Promise<string> {
  const revision = await save(buckets, id, at, options);
  await sealEdit(db, id, at + 2, { touch: false });
  return revision;
}

function mark(id: string): number | null {
  const row = sqlite
    .prepare(
      "SELECT thumbnail_superseded_at AS mark FROM sketches WHERE id = ?"
    )
    .get(id) as { mark: number | null };
  return row.mark;
}

function setMark(id: string, value: number | null): void {
  sqlite
    .prepare("UPDATE sketches SET thumbnail_superseded_at = ? WHERE id = ?")
    .run(value, id);
}

let bucket: FakeBucket;

const run = (now: number, limits: ThumbnailGcLimits = THUMBNAIL_GC_LIMITS) =>
  collectThumbnails(db, bucket.asR2(), now, GRACE_MS, limits);

// ---------------------------------------------------------------------------
// 印を付ける経路
// ---------------------------------------------------------------------------

describe("置き換えの印を付ける", () => {
  beforeEach(() => {
    freshDatabase();
    bucket = new FakeBucket();
    insertSketch("A");
  });

  it("サムネイルを記すと、印が無ければ今の時刻を入れ、あれば早い方を残す", async () => {
    expect(mark("A")).toBeNull();
    await save([bucket], "A", T0);
    expect(mark("A")).toBe(T0);
    await save([bucket], "A", T0 + DAY_MS, { motion: true });
    expect(mark("A")).toBe(T0);
  });

  it("動画を記しても印を入れる", async () => {
    const revision = await save([bucket], "A", T0);
    setMark("A", null);
    await setMotionThumbnail(db, "A", OWNER, { revision, mime: WEBM }, T0 + 5);
    expect(mark("A")).toBe(T0 + 5);
  });

  it("記す文が書けなくても (版が進んでいた)、R2 には置いたので印を入れる", async () => {
    await save([bucket], "A", T0);
    setMark("A", null);
    // 撮っている間に版が進んだ。古い版の 1 枚は R2 に置かれたが、作品の顔にはならない。
    expect(
      await setThumbnailRevision(db, "A", OWNER, nextRevision(), null, T0 + 9)
    ).toBe(false);
    expect(mark("A")).toBe(T0 + 9);
    setMark("A", null);
    expect(
      await setMotionThumbnail(
        db,
        "A",
        OWNER,
        { revision: nextRevision(), mime: WEBM },
        T0 + 10
      )
    ).toBe(false);
    expect(mark("A")).toBe(T0 + 10);
  });

  it("区切りが顔だった 1 枚を外すとき、印が無ければ 0 にし、あれば残す", async () => {
    await saveAndSeal([bucket], "A", T0);
    setMark("A", null);
    // 顔と今が同じ版のまま区切っても、守っていたものは外れない。
    await sealEdit(db, "A", T0 + 1, { touch: false });
    expect(mark("A")).toBeNull();

    // 顔を置き換えた 1 枚が上がったときの印は、外れた 1 枚が消せるようになる時刻より後にならない。
    await save([bucket], "A", T0 + DAY_MS);
    expect(mark("A")).toBe(T0 + DAY_MS);
    await sealEdit(db, "A", T0 + DAY_MS + 1, { touch: false });
    expect(mark("A")).toBe(T0 + DAY_MS);

    // 回収が間に見に来て印を消していた (顔の 1 枚は待ちに数えない)。
    await save([bucket], "A", T0 + 2 * DAY_MS);
    setMark("A", null);
    await sealEdit(db, "A", T0 + 2 * DAY_MS + 1, { touch: false });
    expect(mark("A")).toBe(0);
  });

  it("顔に何も無かった作品を初めて区切っても、印を 0 にしない", async () => {
    await save([bucket], "A", T0);
    setMark("A", null);
    await sealEdit(db, "A", T0 + 1, { touch: false });
    expect(mark("A")).toBeNull();
  });

  it("作品を消すと印も消える (並びから外れる)", async () => {
    await save([bucket], "A", T0);
    expect(await deleteSketch(db, "A", OWNER, T0 + 1)).not.toBeNull();
    expect(mark("A")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 回収の 1 起動
// ---------------------------------------------------------------------------

describe("印が猶予を過ぎた作品だけを見る", () => {
  beforeEach(() => {
    freshDatabase();
    bucket = new FakeBucket();
  });

  it("置き換えから猶予を過ぎた作品を見て消し、待つものが無ければ印を消す", async () => {
    insertSketch("A");
    insertSketch("B");
    const old = await saveAndSeal([bucket], "A", T0);
    const kept = await saveAndSeal([bucket], "A", T0 + DAY_MS);
    // B は 1 度しか保存していない — 置き換えが無いので、印はあっても消すものが無い。
    await saveAndSeal([bucket], "B", T0);

    const report = await run(T0 + DAY_MS + GRACE_MS);
    expect(report.deleted).toBe(1);
    expect(report.deletedBytes).toBe(STILL_BYTES);
    expect(bucket.has(thumbnailKey("A", old))).toBe(false);
    expect(bucket.has(thumbnailKey("A", kept))).toBe(true);
    expect(mark("A")).toBeNull();
    expect(mark("B")).toBeNull();
    expect(report.backlog).toBe(0);

    // 回収を済ませた作品は、次に置き換えがあるまで一覧しない (空振りしない)。
    bucket.lists = 0;
    const again = await run(T0 + DAY_MS + GRACE_MS + DAY_MS);
    expect(again.scanned).toBe(0);
    expect(bucket.lists).toBe(0);
  });

  it("猶予の内に残った版があれば、それが猶予を過ぎる日を印にして、その日まで見ない", async () => {
    insertSketch("A");
    await saveAndSeal([bucket], "A", T0);
    await saveAndSeal([bucket], "A", T0 + DAY_MS);
    await saveAndSeal([bucket], "A", T0 + 10 * DAY_MS);

    const now = T0 + DAY_MS + GRACE_MS;
    expect((await run(now)).deleted).toBe(1);
    // 2 枚目は 10 日目に置き換わった。
    expect(mark("A")).toBe(T0 + 10 * DAY_MS);

    bucket.lists = 0;
    expect((await run(now + 8 * DAY_MS)).scanned).toBe(0);
    expect(bucket.lists).toBe(0);
    expect((await run(now + 9 * DAY_MS)).deleted).toBe(1);
    expect(mark("A")).toBeNull();
  });

  it("ちょうど猶予が経った作品は見に行き、1ms 足りない作品は一覧もしない", async () => {
    insertSketch("A");
    const old = await saveAndSeal([bucket], "A", T0);
    // 1 枚目の印は回収が済ませた体。2 枚目が上がった時刻が置き換えの時刻。
    setMark("A", null);
    await saveAndSeal([bucket], "A", T0 + DAY_MS);
    const replacedAt = mark("A")!;
    expect(replacedAt).toBe(T0 + DAY_MS);

    expect((await run(replacedAt + GRACE_MS - 1)).scanned).toBe(0);
    expect(bucket.lists).toBe(0);
    expect(bucket.has(thumbnailKey("A", old))).toBe(true);

    const report = await run(replacedAt + GRACE_MS);
    expect(report.scanned).toBe(1);
    expect(bucket.has(thumbnailKey("A", old))).toBe(false);
  });

  it("今の 1 枚と顔の 1 枚は、静止画も動画も、猶予を過ぎていても消さない", async () => {
    insertSketch("A");
    const face = await saveAndSeal([bucket], "A", T0, { motion: true });
    // 編集の回の途中 (区切っていない)。顔は 1 枚目のまま、今は 3 枚目。
    const middle = await save([bucket], "A", T0 + DAY_MS, { motion: true });
    const current = await save([bucket], "A", T0 + 2 * DAY_MS, {
      motion: true,
    });

    await run(T0 + 2 * DAY_MS + GRACE_MS + DAY_MS);
    const key = (revision: string) => [
      thumbnailKey("A", revision),
      motionKey("A", { revision, mime: WEBM }),
    ];
    for (const k of [...key(face), ...key(current)]) {
      expect(bucket.has(k)).toBe(true);
    }
    for (const k of key(middle)) expect(bucket.has(k)).toBe(false);
    // 顔の 1 枚は待ちに数えないので、印は消える。区切りが付け直す。
    expect(mark("A")).toBeNull();

    await sealEdit(db, "A", T0 + 40 * DAY_MS, { touch: false });
    expect(mark("A")).toBe(0);
    await run(T0 + 41 * DAY_MS);
    for (const k of key(face)) expect(bucket.has(k)).toBe(false);
    for (const k of key(current)) expect(bucket.has(k)).toBe(true);
  });
});

describe("1 起動の上限と、続きからの再開", () => {
  beforeEach(() => {
    freshDatabase();
    bucket = new FakeBucket();
  });

  it(`候補が ${SKETCH_LIMIT} 件 (前の方式の 50 件) を超えたら、印の古い順に次の起動へ回す`, async () => {
    const total = SKETCH_LIMIT + 20;
    for (let index = 0; index < total; index += 1) {
      // ID の若い作品ほど新しく置き換わった。ID の順に見ると古いものが後回しになる。
      const id = `s${String(index).padStart(5, "0")}`;
      insertSketch(id);
      const at = T0 + (total - index) * 60_000;
      await saveAndSeal([bucket], id, at);
      await saveAndSeal([bucket], id, at + 1000);
    }
    const now = T0 + DAY_MS + GRACE_MS;

    const first = await run(now);
    expect(first.scanned).toBe(SKETCH_LIMIT);
    expect(first.deleted).toBe(SKETCH_LIMIT);
    expect(first.backlog).toBe(20);
    // 後回しになったのは、いちばん新しく置き換わった (ID の若い) 20 件。
    for (let index = 0; index < 20; index += 1) {
      expect(bucket.count(`s${String(index).padStart(5, "0")}`)).toBe(2);
    }
    expect(bucket.count(`s${String(20).padStart(5, "0")}`)).toBe(1);

    const second = await run(now + DAY_MS);
    expect(second.scanned).toBe(20);
    expect(second.backlog).toBe(0);
  });

  it("1 起動の D1 のクエリは、上限まで埋まっても 7 回 (ADR 0047)", async () => {
    for (let index = 0; index < SKETCH_LIMIT + 5; index += 1) {
      const id = `q${String(index).padStart(5, "0")}`;
      insertSketch(id);
      await saveAndSeal([bucket], id, T0);
      await saveAndSeal([bucket], id, T0 + 1000);
    }
    queries = 0;
    await run(T0 + DAY_MS + GRACE_MS);
    // 候補 1 + 印の書き戻し 5 batch + 滞留の数 1。
    expect(queries).toBe(7);
  });

  it("1 作品のサムネイルが 2 ページを超えても、1 回でめくり切って消す", async () => {
    insertSketch("A");
    const total = 2500;
    let last = "";
    for (let index = 0; index < total; index += 1) {
      last = await saveAndSeal([bucket], "A", T0 + index * 1000);
    }
    const report = await run(T0 + total * 1000 + GRACE_MS);
    expect(report.listed).toBe(3);
    expect(report.deleted).toBe(total - 1);
    expect(bucket.count("A")).toBe(1);
    expect(bucket.has(thumbnailKey("A", last))).toBe(true);
    expect(mark("A")).toBeNull();
  });

  it("1 作品の上限で打ち切ったら、見えた分を消して印を残し、次の起動が続きを消す", async () => {
    insertSketch("A");
    const total = 2500;
    for (let index = 0; index < total; index += 1) {
      await saveAndSeal([bucket], "A", T0 + index * 1000);
    }
    const limits = { sketches: 10, pagesPerSketch: 1, listBudget: 10 };
    const now = T0 + total * 1000 + GRACE_MS;

    const first = await run(now, limits);
    expect(first.listed).toBe(1);
    expect(first.deleted).toBeGreaterThan(0);
    expect(mark("A")).not.toBeNull();
    expect(mark("A")! <= now - GRACE_MS).toBe(true);

    let day = 1;
    while (bucket.count("A") > 1 && day < 10) {
      await run(now + day * DAY_MS, limits);
      day += 1;
    }
    expect(bucket.count("A")).toBe(1);
    expect(mark("A")).toBeNull();
  });

  it("一覧の回数の予算が尽きたら、始めていない作品は次の起動へ回す", async () => {
    for (const id of ["A", "B", "C", "D", "E"]) {
      insertSketch(id);
      await saveAndSeal([bucket], id, T0);
      await saveAndSeal([bucket], id, T0 + 1000);
    }
    const limits = { sketches: 10, pagesPerSketch: 2, listBudget: 4 };
    const now = T0 + DAY_MS + GRACE_MS;

    const first = await run(now, limits);
    // 4 回の予算で、上限 2 ページの作品を始められるのは 3 件目まで (残り 1 回なら始めない)。
    expect(first.scanned).toBe(3);
    expect(first.listed).toBe(3);
    expect(first.backlog).toBe(2);
    const second = await run(now + DAY_MS, limits);
    expect(second.scanned).toBe(2);
    expect(second.backlog).toBe(0);
  });

  it("一覧に失敗した作品は印を残し、ほかの作品は進め、次の起動がやり直す", async () => {
    for (const id of ["A", "B"]) {
      insertSketch(id);
      await saveAndSeal([bucket], id, T0);
      await saveAndSeal([bucket], id, T0 + 1000);
    }
    const before = mark("A");
    bucket.failList.add("A");
    const now = T0 + DAY_MS + GRACE_MS;

    const first = await run(now);
    expect(first.failed).toBe(1);
    expect(first.deleted).toBe(1);
    expect(mark("A")).toBe(before);
    expect(mark("B")).toBeNull();
    expect(first.backlog).toBe(1);

    bucket.failList.clear();
    const second = await run(now + DAY_MS);
    expect(second.scanned).toBe(1);
    expect(second.deleted).toBe(1);
    expect(mark("A")).toBeNull();
  });

  it("削除に失敗した作品は印を残し、次の起動がやり直す", async () => {
    insertSketch("A");
    const old = await saveAndSeal([bucket], "A", T0);
    await saveAndSeal([bucket], "A", T0 + 1000);
    bucket.failDelete.add("A");
    const now = T0 + DAY_MS + GRACE_MS;

    expect((await run(now)).failed).toBe(1);
    expect(bucket.has(thumbnailKey("A", old))).toBe(true);
    expect(mark("A")).not.toBeNull();

    bucket.failDelete.clear();
    await run(now + DAY_MS);
    expect(bucket.has(thumbnailKey("A", old))).toBe(false);
    expect(mark("A")).toBeNull();
  });

  it("印の書き戻しに失敗しても (起動ごと落ちても)、次の起動が同じ作品を見直して印を直す", async () => {
    insertSketch("A");
    await saveAndSeal([bucket], "A", T0);
    await saveAndSeal([bucket], "A", T0 + 1000);
    await saveAndSeal([bucket], "A", T0 + 20 * DAY_MS);
    const now = T0 + DAY_MS + GRACE_MS;

    failBatch = true;
    await expect(run(now)).rejects.toThrow("D1 の不調");
    expect(bucket.count("A")).toBe(2);
    expect(mark("A")! <= now - GRACE_MS).toBe(true);

    const second = await run(now + DAY_MS);
    expect(second.scanned).toBe(1);
    expect(second.deleted).toBe(0);
    expect(mark("A")).toBe(T0 + 20 * DAY_MS);
  });

  it("見ている間にサムネイルが記されたら、印を書き戻さず次の起動に任せる", async () => {
    insertSketch("A");
    await saveAndSeal([bucket], "A", T0);
    await saveAndSeal([bucket], "A", T0 + 1000);
    const now = T0 + DAY_MS + GRACE_MS;
    // 一覧した直後に新しい保存が着地する。この一覧には新しい 1 枚が入っていない。
    let raced: string | null = null;
    bucket.onList = async () => {
      bucket.onList = null;
      raced = await saveAndSeal([bucket], "A", now + 1);
    };

    const first = await run(now);
    expect(first.deleted).toBe(1);
    expect(raced).not.toBeNull();
    // 書き戻していれば、待つものが無いとして印を消していた。
    expect(mark("A")).not.toBeNull();
    expect(mark("A")! <= now - GRACE_MS).toBe(true);

    await run(now + DAY_MS);
    // 2 枚目は今の 1 枚に置き換わったばかり。猶予の後に見に来る。
    expect(mark("A")).toBe(now + 1);
  });
});

// ---------------------------------------------------------------------------
// 合成データ: 何十日も回して、前の方式と比べる
// ---------------------------------------------------------------------------

/** 再現できる乱数 (mulberry32)。 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Strategy {
  readonly name: string;
  readonly bucket: FakeBucket;
  /** 1 起動分を回す。 */
  readonly run: (now: number) => Promise<void>;
  /** 一覧して何も消さなかった作品の数。 */
  idle: number;
  deleted: number;
  /** 消せるようになってから消すまでの遅れ (日) と、消した日。 */
  readonly delays: { readonly day: number; readonly days: number }[];
}

interface SketchState {
  readonly id: string;
  readonly thumbnailRevision: string | null;
  readonly motionRevision: string | null;
  readonly publishedThumbnailRevision: string | null;
  readonly publishedMotionRevision: string | null;
}

interface SketchRow {
  id: string;
  thumbnail_revision: string | null;
  motion_thumbnail: string | null;
  published_thumbnail_revision: string | null;
  published_motion_thumbnail: string | null;
}

const SKETCH_COLUMNS = `id, thumbnail_revision, motion_thumbnail,
                published_thumbnail_revision, published_motion_thumbnail`;

function readSketch(id: string): SketchState {
  return toState(
    sqlite
      .prepare(`SELECT ${SKETCH_COLUMNS} FROM sketches WHERE id = ?`)
      .get(id) as unknown as SketchRow
  );
}

function readSketches(): SketchState[] {
  return (
    sqlite
      .prepare(
        `SELECT ${SKETCH_COLUMNS} FROM sketches
          WHERE deleted_at IS NULL ORDER BY id`
      )
      .all() as unknown as SketchRow[]
  ).map(toState);
}

function toState(row: SketchRow): SketchState {
  return {
    id: row.id,
    thumbnailRevision: row.thumbnail_revision,
    motionRevision: row.motion_thumbnail?.split(".")[0] ?? null,
    publishedThumbnailRevision: row.published_thumbnail_revision,
    publishedMotionRevision:
      row.published_motion_thumbnail?.split(".")[0] ?? null,
  };
}

/**
 * 作品を ID の順に 1 起動 50 件ずつ一巡し、1 作品 2 ページまで一覧する前の方式 (ADR 0036)。
 * 比べるための写しで、候補の足切り (台帳に猶予より前の版が 2 つ以上) は「猶予より前に
 * 上がった 1 枚が 2 つ以上」で近似する。判定は本物と同じ `planSketchThumbnailGc`。
 */
function previousStrategy(
  target: FakeBucket,
  history: Map<string, StoredObject[]>
): (now: number) => Promise<{ idle: number }> {
  let cursor = "";
  const r2 = target.asR2();
  return async (now) => {
    const cutoff = now - GRACE_MS;
    const sketches = readSketches().filter(
      (sketch) =>
        sketch.id > cursor &&
        (sketch.thumbnailRevision !== null || sketch.motionRevision !== null) &&
        (history.get(sketch.id) ?? []).filter((o) => o.uploadedAt <= cutoff)
          .length >= 2
    );
    const candidates = sketches.slice(0, 50);
    let idle = 0;
    for (const candidate of candidates) {
      const stored: StoredObject[] = [];
      let pageCursor: string | undefined;
      for (let page = 0; page < 2; page += 1) {
        const listed = await r2.list({
          prefix: `thumbs/${candidate.id}/`,
          limit: 1000,
          ...(pageCursor === undefined ? {} : { cursor: pageCursor }),
        });
        for (const object of listed.objects) {
          stored.push({
            key: object.key,
            uploadedAt: object.uploaded.getTime(),
          });
        }
        if (!listed.truncated) break;
        pageCursor = listed.cursor;
      }
      const plan = planSketchThumbnailGc(
        { ...candidate, sketchId: candidate.id },
        stored,
        cutoff
      );
      if (plan.keys.length === 0) idle += 1;
      for (let index = 0; index < plan.keys.length; index += 1000) {
        await r2.delete([...plan.keys.slice(index, index + 1000)]);
      }
    }
    const last = candidates[candidates.length - 1];
    cursor = last === undefined || candidates.length < 50 ? "" : last.id;
    return { idle };
  };
}

describe("合成データで何十日も回す (#800)", () => {
  /** 作品の数。Issue の見積もり (12,000 作品で一巡 240 日) と同じ大きさ。 */
  const SKETCHES = 12_000;
  /** 回す日数。 */
  const DAYS = 150;
  /** 1 日に保存される作品の割合。 */
  const EDIT_RATE = 0.01;
  /** 滞留を数える間隔 (日)。 */
  const SAMPLE_EVERY = 10;

  it("期限の来た画像の滞留が減り続け、保護対象を消さず、空振りも遅れも前の方式より小さい", async () => {
    revisionSerial = 0;
    // 印の列ができる前の形に、既に溜まっているサムネイルを入れてから印のマイグレーションを当てる。
    freshDatabase((n) => n < MARK_MIGRATION);
    const rand = random(800);
    const marked = new FakeBucket();
    const previous = new FakeBucket();
    const buckets = [marked, previous];
    /** 消えない記録。どの 1 枚がいつ置き換わったかの正解を持つ。 */
    const history = new Map<string, StoredObject[]>();
    /** 顔の 1 枚から外れた時刻 (守られていた間は消せない)。 */
    const releasedAt = new Map<string, number>();
    const sizes = new Map<string, number>();
    const record = (id: string, object: FakeObject) => {
      for (const target of buckets) target.put(object);
      history.set(id, [
        ...(history.get(id) ?? []),
        { key: object.key, uploadedAt: object.uploaded },
      ]);
      sizes.set(object.key, object.size);
    };

    const start = T0;
    const ids: string[] = [];
    for (let index = 0; index < SKETCHES; index += 1) {
      const id = `w${String(index).padStart(6, "0")}`;
      ids.push(id);
      insertSketch(id);
      // 移行の前の 300 日に 1〜12 回保存していた。半分の作品は動画も撮れていた。
      const saves = 1 + Math.floor(rand() * 12);
      const withMotion = rand() < 0.5;
      const times = Array.from(
        { length: saves },
        () => start - Math.floor(rand() * 300 * DAY_MS)
      ).sort((a, b) => a - b);
      let revision = "";
      for (const at of times) {
        revision = nextRevision();
        record(id, {
          key: thumbnailKey(id, revision),
          uploaded: at,
          size: STILL_BYTES,
        });
        if (withMotion) {
          record(id, {
            key: motionKey(id, { revision, mime: WEBM }),
            uploaded: at + 1,
            size: MOTION_BYTES,
          });
        }
      }
      const motion = withMotion ? `${revision}.webm` : null;
      sqlite
        .prepare(
          `UPDATE sketches
              SET current_revision = ?1, published_revision = ?1,
                  thumbnail_revision = ?1, published_thumbnail_revision = ?1,
                  motion_thumbnail = ?2, published_motion_thumbnail = ?2
            WHERE id = ?3`
        )
        .run(revision, motion, id);
    }
    applyMigrations((n) => n >= MARK_MIGRATION);
    db = asD1();

    // 消すときに、消してよいものかを正解と突き合わせる (どちらの方式も)。
    let maxListsPerRun = 0;
    let checkCutoff = 0;
    let checkNow = 0;
    let currentDay = 0;
    const guard =
      (strategy: () => Strategy) => async (keys: readonly string[]) => {
        const id = keys[0]!.split("/")[1]!;
        const state = readSketch(id);
        const protectedKeys = new Set<string>();
        for (const revision of [
          state.thumbnailRevision,
          state.publishedThumbnailRevision,
        ]) {
          if (revision !== null) protectedKeys.add(thumbnailKey(id, revision));
        }
        for (const revision of [
          state.motionRevision,
          state.publishedMotionRevision,
        ]) {
          if (revision !== null) {
            protectedKeys.add(motionKey(id, { revision, mime: WEBM }));
          }
        }
        const truth = new Set(
          planSketchThumbnailGc(
            { ...state, sketchId: id },
            history.get(id) ?? [],
            checkCutoff
          ).keys
        );
        const objects = history.get(id) ?? [];
        for (const key of keys) {
          expect(protectedKeys.has(key)).toBe(false);
          expect(truth.has(key)).toBe(true);
          // 遅れ: 次の 1 枚が上がってから猶予を過ぎた時刻 (顔だった 1 枚は外れた時刻も) から。
          const kind = key.endsWith(".png") ? ".png" : ".webm";
          const sameKind = objects
            .filter((o) => o.key.endsWith(kind))
            .sort((a, b) => a.uploadedAt - b.uploadedAt);
          const at = sameKind.findIndex((o) => o.key === key);
          const dueAt = Math.max(
            sameKind[at + 1]!.uploadedAt + GRACE_MS,
            releasedAt.get(key) ?? 0
          );
          strategy().delays.push({
            day: currentDay,
            days: (checkNow - dueAt) / DAY_MS,
          });
          strategy().deleted += 1;
        }
      };

    const markedStrategy: Strategy = {
      name: "置き換えの印 (ADR 0134)",
      bucket: marked,
      run: async (now) => {
        const report = await collectThumbnails(
          db,
          marked.asR2(),
          now,
          GRACE_MS
        );
        markedStrategy.idle += report.idle;
        // 1 起動の R2 へのリクエストは一覧の予算の 2 倍 (一覧 + 削除) に収まる (ADR 0047)。
        expect(report.listed).toBeLessThanOrEqual(
          THUMBNAIL_GC_LIMITS.listBudget
        );
        maxListsPerRun = Math.max(maxListsPerRun, report.listed);
      },
      idle: 0,
      deleted: 0,
      delays: [],
    };
    const runPrevious = previousStrategy(previous, history);
    const previousStrategyState: Strategy = {
      name: "ID の順に一巡 (ADR 0036)",
      bucket: previous,
      run: async (now) => {
        previousStrategyState.idle += (await runPrevious(now)).idle;
      },
      idle: 0,
      deleted: 0,
      delays: [],
    };
    const strategies = [markedStrategy, previousStrategyState];
    marked.onDelete = guard(() => markedStrategy);
    previous.onDelete = guard(() => previousStrategyState);

    /** 期限が来ているのに残っている画像 (件数とバイト数)。 */
    const overdue = (target: FakeBucket, cutoff: number) => {
      let count = 0;
      let bytes = 0;
      for (const state of readSketches()) {
        const due = planSketchThumbnailGc(
          { ...state, sketchId: state.id },
          history.get(state.id) ?? [],
          cutoff
        ).keys;
        for (const key of due) {
          if (target.has(key)) {
            count += 1;
            bytes += sizes.get(key) ?? 0;
          }
        }
      }
      return { count, bytes };
    };

    const samples: {
      day: number;
      strategy: string;
      overdue: number;
      overdueMB: number;
      lists: number;
      idle: number;
      deleted: number;
    }[] = [];
    const sample = (day: number, now: number) => {
      for (const strategy of strategies) {
        const { count, bytes } = overdue(strategy.bucket, now - GRACE_MS);
        samples.push({
          day,
          strategy: strategy.name,
          overdue: count,
          overdueMB: Math.round(bytes / 1e6),
          lists: strategy.bucket.lists,
          idle: strategy.idle,
          deleted: strategy.deleted,
        });
      }
    };

    /** 区切って、顔から外れた 1 枚の時刻を残す (それまでは消せない)。 */
    const seal = async (id: string, at: number) => {
      const before = readSketch(id);
      await sealEdit(db, id, at, { touch: false });
      if (
        before.publishedThumbnailRevision !== null &&
        before.publishedThumbnailRevision !== before.thumbnailRevision
      ) {
        releasedAt.set(thumbnailKey(id, before.publishedThumbnailRevision), at);
      }
      if (
        before.publishedMotionRevision !== null &&
        before.publishedMotionRevision !== before.motionRevision
      ) {
        releasedAt.set(
          motionKey(id, {
            revision: before.publishedMotionRevision,
            mime: WEBM,
          }),
          at
        );
      }
    };
    const unsealed = new Set<string>();

    for (let day = 0; day < DAYS; day += 1) {
      const dayStart = start + day * DAY_MS;
      currentDay = day;
      // 03:00 に Cron。
      checkNow = dayStart + 3 * 60 * 60 * 1000;
      checkCutoff = checkNow - GRACE_MS;
      // 区切り損ねた編集の回は、Cron が回収より先に区切る (`sealIdleEdits` — worker.ts の順)。
      for (const id of unsealed) await seal(id, checkNow - 1);
      unsealed.clear();
      if (day % SAMPLE_EVERY === 0) sample(day, checkNow);
      for (const strategy of strategies) await strategy.run(checkNow);

      // 06:00〜23:00 に保存。区切りは保存した日の終わりに 7 割 (作者が見せる・30 分保存が無い)、
      // 残りは翌朝の Cron。
      const edited = new Set<string>();
      const edits = Math.round(SKETCHES * EDIT_RATE);
      for (let n = 0; n < edits; n += 1) {
        edited.add(ids[Math.floor(rand() * ids.length)]!);
      }
      for (const id of edited) {
        const withMotion = rand() < 0.5;
        // 保存は時刻の順に着地する (撮影が前後するのは下の「記せなかった 1 枚」だけ)。
        const times = Array.from(
          { length: 1 + Math.floor(rand() * 8) },
          () =>
            dayStart +
            6 * 60 * 60 * 1000 +
            Math.floor(rand() * 17 * 60 * 60 * 1000)
        ).sort((a, b) => a - b);
        for (const at of times) {
          const revision = nextRevision();
          sqlite
            .prepare("UPDATE sketches SET current_revision = ? WHERE id = ?")
            .run(revision, id);
          if (rand() < 0.02) {
            // 撮っている間に版が進んだ: R2 に置いたが記せなかった 1 枚。
            const stale = nextRevision();
            record(id, {
              key: thumbnailKey(id, stale),
              uploaded: at,
              size: STILL_BYTES,
            });
            await setThumbnailRevision(db, id, OWNER, stale, null, at);
            continue;
          }
          record(id, {
            key: thumbnailKey(id, revision),
            uploaded: at,
            size: STILL_BYTES,
          });
          await setThumbnailRevision(db, id, OWNER, revision, null, at);
          if (withMotion) {
            const ref = { revision, mime: WEBM };
            record(id, {
              key: motionKey(id, ref),
              uploaded: at + 1,
              size: MOTION_BYTES,
            });
            await setMotionThumbnail(db, id, OWNER, ref, at + 1);
          }
        }
        if (rand() < 0.7) await seal(id, dayStart + DAY_MS - 1);
        else unsealed.add(id);
      }
    }
    sample(DAYS, start + DAYS * DAY_MS + 3 * 60 * 60 * 1000);

    if (process.env.THUMBNAIL_GC_SIM_REPORT) {
      console.table(samples);
      const stats = (values: readonly number[]) => {
        const sorted = [...values].sort((x, y) => x - y);
        const at = (q: number) =>
          sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
        return {
          n: sorted.length,
          median: at(0.5)?.toFixed(2),
          p95: at(0.95)?.toFixed(2),
          max: sorted[sorted.length - 1]?.toFixed(2),
        };
      };
      for (const strategy of strategies) {
        console.log(
          strategy.name,
          JSON.stringify({
            deleted: strategy.deleted,
            lists: strategy.bucket.lists,
            deletes: strategy.bucket.deletes,
            idle: strategy.idle,
            delayDaysAll: stats(strategy.delays.map((d) => d.days)),
            delayDaysFromDay30: stats(
              strategy.delays.filter((d) => d.day >= 30).map((d) => d.days)
            ),
          })
        );
      }
    }

    const series = (name: string) =>
      samples.filter((s) => s.strategy === name).map((s) => s.overdue);
    const markedSeries = series(markedStrategy.name);
    const previousSeries = series(previousStrategyState.name);

    // 移行の時点では溜まっている。印の方式は最初の一巡 (12,000 / 500 = 24 日) で吐き出し、
    // その間も減り続ける。
    expect(markedSeries[0]).toBeGreaterThan(10_000);
    expect(markedSeries[1]!).toBeLessThan(markedSeries[0]!);
    expect(markedSeries[2]!).toBeLessThan(markedSeries[1]!);
    expect(markedSeries[3]!).toBeLessThan(markedSeries[2]!);
    // その後は、期限の来た画像をおおむね翌日の Cron までに消し続ける。残るのは、前回の
    // Cron の後に期限が来た分 (1 日分) と、撮影が保存と前後した 1 枚が挟まった作品の分だけで、
    // 溜まり続けない。
    const steady = markedSeries.slice(3);
    for (const value of steady) {
      expect(value).toBeLessThan(markedSeries[0]! / 50);
    }
    expect(Math.max(...steady)).toBeLessThan(Math.min(...steady) * 2);
    // 前の方式は 150 日では一巡 (240 日) に届かず、まだ溜まっている。
    expect(previousSeries[previousSeries.length - 1]!).toBeGreaterThan(
      markedSeries[markedSeries.length - 1]! * 20
    );
    // 空振り (一覧して何も消さなかった作品) は一覧の 1 割に満たない。印が付くのは
    // 置き換えのあった作品だけで、見に行くのは何かが消せるようになる日だから。
    expect(markedStrategy.idle).toBeLessThan(markedStrategy.bucket.lists / 10);
    expect(maxListsPerRun).toBeLessThanOrEqual(THUMBNAIL_GC_LIMITS.listBudget);
    // 移行の後の一巡を過ぎてから消したものは、ほとんどが期限から 1 日以内 (日次の Cron なので、
    // 期限が来てから次の起動までの 1 日未満だけ遅れる)。撮影が前後した 1 枚が挟まった作品だけは
    // 遅れうるが、猶予 1 回分 (30 日) を超えない。
    const settled = markedStrategy.delays.filter((d) => d.day >= 30);
    expect(settled.length).toBeGreaterThan(10_000);
    const withinADay = settled.filter((d) => d.days >= 0 && d.days < 1);
    expect(withinADay.length / settled.length).toBeGreaterThan(0.98);
    for (const { days } of settled) {
      expect(days).toBeGreaterThanOrEqual(0);
      expect(days).toBeLessThan(THUMBNAIL_GC_GRACE_DAYS + 1);
    }
  }, 120_000);
});
