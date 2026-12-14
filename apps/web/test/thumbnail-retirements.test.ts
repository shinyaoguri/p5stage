/**
 * 差し替えの予定表 (`thumbnail_retirements`) の回収 (#800 / #891 / ADR 0134)。
 *
 * 回収は Cron からしか走らず、境界を実地で試すには差し替えて 30 日待つしかない。照合と
 * 消す順 (R2 → 行) は SQL と R2 の呼び出しの間にある性質なので、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーションをすべて当て、偽の R2 と組み合わせて回す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  setCurrentRevision,
  setMotionThumbnail,
  setThumbnailRevision,
} from "../src/lib/sketches/store";
import {
  planRetirement,
  retirementDueAt,
} from "../src/lib/sketches/thumbnail-retirement-plan";
import {
  collectThumbnailRetirements,
  type RetirementLimits,
} from "../src/lib/sketches/thumbnail-retirements";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const DAY = 24 * 3600 * 1000;
const GRACE = 30 * DAY;
const OWNER = 7;
const SKETCH = "AAAAAAAAAAAAAAAA";
const REV1 = "1".repeat(40);
const REV2 = "2".repeat(40);
const EDITED = { fingerprint: "edited", template: false } as const;

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

let sqlite: DatabaseSync;
let db: D1Database;
/** D1 へ送ったクエリの数 (batch は 1 と数える — ADR 0047)。 */
let queries: number;

function asD1(): D1Database {
  const execute = ({ sql, args }: Statement) => {
    if (/^\s*SELECT/i.test(sql)) {
      return {
        results: sqlite.prepare(sql).all(...args),
        meta: { changes: 0 },
      };
    }
    const info = sqlite.prepare(sql).run(...args);
    return { results: [], meta: { changes: Number(info.changes) } };
  };
  const statement = (sql: string, args: SQLInputValue[]) => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      queries += 1;
      return Promise.resolve({ success: true, ...execute({ sql, args }) });
    },
    all: () => {
      queries += 1;
      return Promise.resolve(execute({ sql, args }));
    },
    first: () => {
      queries += 1;
      return Promise.resolve(sqlite.prepare(sql).get(...args) ?? null);
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Statement[]) => {
      queries += 1;
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(execute);
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

/** 偽の R2。消したキーを覚え、`failing` の間は投げる。 */
function fakeBucket() {
  const deleted: string[] = [];
  const calls: string[][] = [];
  let failing = false;
  return {
    deleted,
    calls,
    fail(value: boolean) {
      failing = value;
    },
    bucket: {
      delete: (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        calls.push(list);
        if (failing) return Promise.reject(new Error("R2 が落ちている"));
        deleted.push(...list);
        return Promise.resolve();
      },
    } as Pick<R2Bucket, "delete">,
  };
}

function rows(): { key: string; due_at: number }[] {
  return sqlite
    .prepare("SELECT key, due_at FROM thumbnail_retirements ORDER BY key")
    .all() as { key: string; due_at: number }[];
}

function insertSketch(id: string, revision = REV1): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision)
       VALUES (?, ?, ?, 'sketch', 'public', 0, 0, ?)`
    )
    .run(id, OWNER, `gist-${id}`, revision);
}

function queue(key: string, sketchId: string, dueAt: number): void {
  sqlite
    .prepare(
      "INSERT INTO thumbnail_retirements (key, sketch_id, due_at) VALUES (?, ?, ?)"
    )
    .run(key, sketchId, dueAt);
}

const stillKey = (sketchId: string, id: string) =>
  `thumbs/${sketchId}/${id}.png`;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  queries = 0;
  db = asD1();
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${OWNER}, 'author', NULL, 0, 0)`
  );
  insertSketch(SKETCH);
});

describe("planRetirement", () => {
  const alive = {
    deleted: false,
    thumbnailRevision: `${REV1}~b`,
    motionThumbnail: `${REV1}~b.mp4`,
    publishedThumbnailRevision: REV1,
    publishedMotionThumbnail: null,
  };

  it("今の 1 枚・公開中の 1 枚なら送る", () => {
    for (const key of [
      stillKey(SKETCH, `${REV1}~b`),
      stillKey(SKETCH, REV1),
      `thumbs/${SKETCH}/${REV1}~b.mp4`,
    ]) {
      expect(
        planRetirement({ key, sketchId: SKETCH, sketch: alive }),
        key
      ).toBe("postpone");
    }
  });

  it("どこからも使われていなければ消す (静止画と動画を取り違えない)", () => {
    expect(
      planRetirement({
        key: stillKey(SKETCH, `${REV1}~a`),
        sketchId: SKETCH,
        sketch: alive,
      })
    ).toBe("delete");
    // 静止画の今の 1 枚と同じ識別子でも、動画のキーなら動画の列で見る。
    expect(
      planRetirement({
        key: `thumbs/${SKETCH}/${REV1}~b.webm`,
        sketchId: SKETCH,
        sketch: alive,
      })
    ).toBe("delete");
  });

  it("作品が無い・削除済みなら行だけ消す", () => {
    const key = stillKey(SKETCH, `${REV1}~a`);
    expect(planRetirement({ key, sketchId: SKETCH, sketch: null })).toBe(
      "drop"
    );
    expect(
      planRetirement({
        key,
        sketchId: SKETCH,
        sketch: { ...alive, deleted: true },
      })
    ).toBe("drop");
  });

  it("読めないキー・別の作品のキーは R2 に触らない", () => {
    for (const key of [
      "thumbs/x/y.json",
      `gists/${SKETCH}/${REV1}.json`,
      stillKey("BBBBBBBBBBBBBBBB", `${REV1}~a`),
    ]) {
      expect(
        planRetirement({ key, sketchId: SKETCH, sketch: alive }),
        key
      ).toBe("drop");
    }
  });

  it("期限は猶予の後 (E2E は時間で縮める)", () => {
    expect(retirementDueAt(1000)).toBe(1000 + GRACE);
    expect(retirementDueAt(1000, "2")).toBe(1000 + 2 * 3600 * 1000);
  });
});

describe("collectThumbnailRetirements", () => {
  const A = `${REV1}~a1`;
  const B = `${REV1}~b2`;
  const NOW = 100 * DAY;

  it("期限前の行には触らない", async () => {
    queue(stillKey(SKETCH, A), SKETCH, NOW + 1);
    const r2 = fakeBucket();
    const report = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(report).toMatchObject({ deleted: 0, rounds: 0, stopped: "drained" });
    expect(r2.calls).toEqual([]);
    expect(rows()).toEqual([{ key: stillKey(SKETCH, A), due_at: NOW + 1 }]);
  });

  it("差し替えで外れた 1 枚は、期限が来たら R2 から消して行も消す", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 0 });
    await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: NOW });
    const r2 = fakeBucket();
    const report = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(report).toMatchObject({ deleted: 1, postponed: 0, dropped: 0 });
    expect(r2.deleted).toEqual([stillKey(SKETCH, A)]);
    expect(rows()).toEqual([]);
  });

  it("今の 1 枚・公開中の 1 枚としてまだ使われていれば、消さずに期限を送る", async () => {
    // A を顔に区切った後、B に差し替えた。A は外れたが、区切りまでは顔に残る。
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 0 });
    sqlite
      .prepare(
        `UPDATE sketches SET published_revision = current_revision,
                published_thumbnail_revision = thumbnail_revision WHERE id = ?`
      )
      .run(SKETCH);
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    const C = `${REV2}~c3`;
    await setThumbnailRevision(db, SKETCH, OWNER, C, null, { retireAt: NOW });
    // 動画も今の 1 本を指したまま積まれた (古いデータ)。
    await setMotionThumbnail(db, SKETCH, OWNER, {
      revision: C,
      mime: "video/mp4",
    });
    queue(`thumbs/${SKETCH}/${C}.mp4`, SKETCH, NOW);

    const r2 = fakeBucket();
    const report = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(report).toMatchObject({ deleted: 0, postponed: 2 });
    expect(r2.calls).toEqual([]);
    expect(rows()).toEqual([
      { key: stillKey(SKETCH, A), due_at: NOW + GRACE },
      { key: `thumbs/${SKETCH}/${C}.mp4`, due_at: NOW + GRACE },
    ]);

    // 区切りが顔を C に進めた後の起動 (30 日後) で、A は消える。
    sqlite
      .prepare(
        `UPDATE sketches SET published_revision = current_revision,
                published_thumbnail_revision = thumbnail_revision WHERE id = ?`
      )
      .run(SKETCH);
    const later = await collectThumbnailRetirements(db, r2.bucket, NOW + GRACE);
    expect(later).toMatchObject({ deleted: 1, postponed: 1 });
    expect(r2.deleted).toEqual([stillKey(SKETCH, A)]);
  });

  it("作品が消えていれば、R2 に触らず行だけ消す", async () => {
    queue(stillKey("GONEGONEGONEGONE", A), "GONEGONEGONEGONE", NOW);
    insertSketch("TOMBTOMBTOMBTOMB");
    sqlite
      .prepare("UPDATE sketches SET deleted_at = 1 WHERE id = ?")
      .run("TOMBTOMBTOMBTOMB");
    queue(stillKey("TOMBTOMBTOMBTOMB", A), "TOMBTOMBTOMBTOMB", NOW);

    const r2 = fakeBucket();
    const report = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(report).toMatchObject({ deleted: 0, dropped: 2 });
    expect(r2.calls).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("R2 の削除に失敗したら消す行を残して止め、次の起動がやり直す", async () => {
    queue(stillKey(SKETCH, A), SKETCH, NOW);
    queue(stillKey("GONEGONEGONEGONE", B), "GONEGONEGONEGONE", NOW);
    await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: NOW });
    queue(stillKey(SKETCH, B), SKETCH, NOW - 1);

    const r2 = fakeBucket();
    r2.fail(true);
    const failed = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(failed).toMatchObject({ deleted: 0, stopped: "failed" });
    // 行だけ消す行と、送る行は書く。消す行は残る。
    expect(rows()).toEqual([
      { key: stillKey(SKETCH, A), due_at: NOW },
      { key: stillKey(SKETCH, B), due_at: NOW + GRACE },
    ]);

    r2.fail(false);
    const retried = await collectThumbnailRetirements(db, r2.bucket, NOW);
    expect(retried).toMatchObject({ deleted: 1, stopped: "drained" });
    expect(r2.deleted).toEqual([stillKey(SKETCH, A)]);
    expect(rows()).toEqual([{ key: stillKey(SKETCH, B), due_at: NOW + GRACE }]);
  });

  it("D1 の予算で回を打ち切り、続きは次の起動が読む", async () => {
    for (let index = 0; index < 7; index += 1) {
      queue(stillKey(SKETCH, `${REV1}~${index}`), SKETCH, NOW - index);
    }
    const limits: RetirementLimits = {
      roundLimit: 2,
      d1Budget: 4,
      timeBudgetMs: 60_000,
      clock: () => 0,
    };
    const r2 = fakeBucket();
    queries = 0;
    const first = await collectThumbnailRetirements(
      db,
      r2.bucket,
      NOW,
      undefined,
      limits
    );
    expect(first).toMatchObject({
      deleted: 4,
      rounds: 2,
      queries: 4,
      stopped: "budget",
    });
    expect(queries).toBe(4);
    // 古い順に消す (期限の早い行が先)。
    expect(r2.deleted).toEqual([
      stillKey(SKETCH, `${REV1}~6`),
      stillKey(SKETCH, `${REV1}~5`),
      stillKey(SKETCH, `${REV1}~4`),
      stillKey(SKETCH, `${REV1}~3`),
    ]);
    expect(rows()).toHaveLength(3);
  });

  it("実時間の目安を過ぎたら次の回に入らない", async () => {
    for (let index = 0; index < 4; index += 1) {
      queue(stillKey(SKETCH, `${REV1}~${index}`), SKETCH, NOW);
    }
    let time = 0;
    const limits: RetirementLimits = {
      roundLimit: 2,
      d1Budget: 100,
      timeBudgetMs: 10,
      clock: () => {
        const now = time;
        time += 6;
        return now;
      },
    };
    const report = await collectThumbnailRetirements(
      db,
      fakeBucket().bucket,
      NOW,
      undefined,
      limits
    );
    expect(report).toMatchObject({ rounds: 1, stopped: "time" });
  });

  it("合成データ: 複数回の実行で滞留が減り、使われている 1 枚は消えない", async () => {
    // 20 作品。どの作品も今の 1 枚と公開中の 1 枚を持ち、外れた 1 枚が 15 枚ずつ積まれている
    // (期限は日ごとにばらける)。今の 1 枚・公開中の 1 枚も (古いデータとして) 積まれている。
    const protectedKeys = new Set<string>();
    const sketches = Array.from(
      { length: 20 },
      (_, index) => `S${String(index).padStart(15, "0")}`
    );
    for (const id of sketches) {
      insertSketch(id);
      const current = `${REV1}~cur`;
      const published = `${REV1}~pub`;
      sqlite
        .prepare(
          `UPDATE sketches SET thumbnail_revision = ?,
                  published_thumbnail_revision = ? WHERE id = ?`
        )
        .run(current, published, id);
      for (const keep of [current, published]) {
        const key = stillKey(id, keep);
        protectedKeys.add(key);
        queue(key, id, 0);
      }
      for (let index = 0; index < 15; index += 1) {
        queue(stillKey(id, `${REV1}~old${index}`), id, index * DAY);
      }
    }
    const limits: RetirementLimits = {
      roundLimit: 25,
      d1Budget: 6,
      timeBudgetMs: 60_000,
      clock: () => 0,
    };
    const r2 = fakeBucket();
    const backlog: number[] = [];
    for (let day = 0; day < 8; day += 1) {
      const now = 20 * DAY + day * DAY;
      await collectThumbnailRetirements(db, r2.bucket, now, undefined, limits);
      backlog.push(
        (
          sqlite
            .prepare(
              "SELECT COUNT(*) AS n FROM thumbnail_retirements WHERE due_at <= ?"
            )
            .get(now) as { n: number }
        ).n
      );
    }
    // 1 起動 3 回 × 25 行 = 75 行。初日は使われている 40 枚 (期限が最も早い) を送ってから
    // 35 枚を消し、2 日目からは 75 枚ずつ消す。送った行は 30 日先なので戻ってこない。
    expect(backlog.slice(0, 5)).toEqual([265, 190, 115, 40, 0]);
    expect(backlog.at(-1)).toBe(0);
    expect(r2.deleted).toHaveLength(300);
    for (const key of protectedKeys) {
      expect(r2.deleted).not.toContain(key);
    }
    // 使われている 1 枚の行は 30 日先へ送られて残る。
    expect(rows()).toHaveLength(protectedKeys.size);
  });
});
