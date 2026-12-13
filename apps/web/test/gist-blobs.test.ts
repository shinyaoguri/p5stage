/**
 * その Gist が一度でも使ったアセットの台帳 (`gist_blobs` — #699 / ADR 0109 決定 4)。
 *
 * p5stage が持つ版のコピーを絞っても、作者の Gist から取った古い版が当時のアセットで
 * 再現できるよう、**版ごとの参照 (`blob_refs`) が消えても実体を守る**。約束は次のとおり。
 *
 * - `gist_blobs` にだけ参照が残る実体は、孤児のマークも削除もされない
 * - どこからも参照されず誰も所有していなければ、今までどおり回収される
 * - 行の数はアセットの種類で決まり、版の数に比例しない
 * - 作品の削除と孤児の Gist の回収は、その Gist の行だけを落とす
 *
 * SQL の中にある性質なので、Node 同梱の SQLite に実際のマイグレーションをすべて当てて、
 * 本物の文を流して確かめる (`deletion-store.test.ts` と同じ形)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  forgetBlob,
  markOrphanBlobs,
  recordBlob,
  recordRefs,
  unmarkRevivedBlobs,
} from "../src/lib/assets/store";
import { forgetOrphanGist } from "../src/lib/sketches/orphan-gists";
import { deleteSketch } from "../src/lib/sketches/store";

// `orphan-gists.ts` は Cron の入口も持つので、Workers の env を読み込む。ここでは使わない。
vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

/** `node:sqlite` を、ここで使う範囲の D1 の形 (batch を含む) に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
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
    run: () => Promise.resolve({ success: true, ...execute({ sql, args }) }),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    // D1 の batch は 1 つのトランザクション。
    batch: (statements: Statement[]) => {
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

const OWNER = 7;
const SKETCH = "AAAAAAAAAAAAAAAA";
const GIST = "gist-own";
const OTHER_GIST = "gist-other";
const CAT = "a".repeat(64);
const DOG = "b".repeat(64);

let sqlite: DatabaseSync;
let db: D1Database;

function migrationNames(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

function migrate(names: readonly string[]): void {
  for (const name of names) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
}

/** 実体だけがあり、誰も所有していないアセットを置く (持ち込んで手放した後の形)。 */
async function putUnowned(sha256: string): Promise<void> {
  await recordBlob(db, OWNER, {
    sha256,
    size: 1,
    mime: "image/png",
    createdAt: 0,
  });
  sqlite.prepare("DELETE FROM user_blobs WHERE sha256 = ?").run(sha256);
}

/** N より古い版を片付けた後の形 (版ごとの参照だけが消えている)。 */
function dropRevisionRefs(): void {
  sqlite.exec("DELETE FROM blob_refs");
}

function gistBlobs(): string[] {
  return sqlite
    .prepare("SELECT gist_id, sha256 FROM gist_blobs ORDER BY gist_id, sha256")
    .all()
    .map((row) => `${String(row.gist_id)} ${String(row.sha256).slice(0, 1)}`);
}

function orphanedAt(sha256: string): unknown {
  return sqlite
    .prepare("SELECT orphaned_at FROM blobs WHERE sha256 = ?")
    .get(sha256)?.orphaned_at;
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  migrate(migrationNames());
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${String(OWNER)}, 'author', NULL, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility,
                           created_at, updated_at, current_revision)
     VALUES ('${SKETCH}', ${String(OWNER)}, '${GIST}', 't', 'public', 0, 0, 'r1')`
  );
});

describe("孤児の回収", () => {
  it("版ごとの参照が消えても、Gist が使ったことのある実体は回収しない", async () => {
    await putUnowned(CAT);
    await recordRefs(db, GIST, "r1", [CAT], 1);
    dropRevisionRefs();

    expect(await markOrphanBlobs(db, 10, 100)).toBe(0);
    // マークが付いた後に参照が戻っていた場合も、最後の確かめで止まる。
    sqlite.prepare("UPDATE blobs SET orphaned_at = 1").run();
    expect(await forgetBlob(db, CAT)).toBe(false);
  });

  it("どこからも参照されず誰も所有していない実体は、今までどおり回収する", async () => {
    await putUnowned(CAT);
    await putUnowned(DOG);
    await recordRefs(db, GIST, "r1", [CAT], 1);

    expect(await markOrphanBlobs(db, 10, 100)).toBe(1);
    expect(orphanedAt(CAT)).toBeNull();
    expect(orphanedAt(DOG)).toBe(10);
    expect(await forgetBlob(db, DOG)).toBe(true);
  });

  it("マークの付いた実体を Gist が使ったら、マークを外す", async () => {
    await putUnowned(CAT);
    await markOrphanBlobs(db, 10, 100);
    await recordRefs(db, GIST, "r1", [CAT], 11);
    dropRevisionRefs();

    expect(await unmarkRevivedBlobs(db)).toBe(1);
    expect(orphanedAt(CAT)).toBeNull();
  });
});

describe("recordRefs", () => {
  it("同じアセットを使う版をいくつ保存しても、Gist ごとの行は増えない", async () => {
    for (const revision of ["r1", "r2", "r3"]) {
      await recordRefs(db, GIST, revision, [CAT, DOG], 1);
    }
    await recordRefs(db, OTHER_GIST, "r1", [CAT], 1);
    expect(gistBlobs()).toEqual(["gist-other a", "gist-own a", "gist-own b"]);
  });
});

describe("台帳を落とす経路", () => {
  beforeEach(async () => {
    await recordRefs(db, GIST, "r1", [CAT, DOG], 1);
    await recordRefs(db, OTHER_GIST, "r1", [CAT], 1);
  });

  it("作品を消したら、その Gist の行だけを落とす", async () => {
    // 持ち主でなければ何も消えない。
    await deleteSketch(db, SKETCH, OWNER + 1, 5);
    expect(gistBlobs()).toHaveLength(3);

    await deleteSketch(db, SKETCH, OWNER, 5);
    expect(gistBlobs()).toEqual(["gist-other a"]);
  });

  it("孤児の Gist を回収したら、その Gist の行だけを落とす", async () => {
    // 作品が指している Gist は落とさない。
    await forgetOrphanGist(db, GIST);
    expect(gistBlobs()).toHaveLength(3);

    await forgetOrphanGist(db, OTHER_GIST);
    expect(gistBlobs()).toEqual(["gist-own a", "gist-own b"]);
  });
});

/**
 * 片付けた版を保存した月の印 (`gist_save_months` — #748) も、Gist の台帳と同じ経路で落とす。
 * 印は版の台帳から写したものなので、台帳が消える経路で残すと、どの作品からも引けない行が残る。
 */
describe("片付けた版の月の印を落とす経路 (#748)", () => {
  beforeEach(() => {
    sqlite.exec(
      `INSERT INTO gist_save_months (gist_id, month, last_saved_at)
       VALUES ('${GIST}', '2026-11', 1), ('${GIST}', '2026-12', 2),
              ('${OTHER_GIST}', '2026-11', 1)`
    );
  });

  function marks(): string[] {
    return sqlite
      .prepare(
        "SELECT gist_id, month FROM gist_save_months ORDER BY gist_id, month"
      )
      .all()
      .map((row) => `${String(row.gist_id)} ${String(row.month)}`);
  }

  it("作品を消したら、その Gist の印だけを落とす", async () => {
    await deleteSketch(db, SKETCH, OWNER + 1, 5);
    expect(marks()).toHaveLength(3);

    await deleteSketch(db, SKETCH, OWNER, 5);
    expect(marks()).toEqual(["gist-other 2026-11"]);
  });

  it("孤児の Gist を回収したら、その Gist の印だけを落とす", async () => {
    await forgetOrphanGist(db, GIST);
    expect(marks()).toHaveLength(3);

    await forgetOrphanGist(db, OTHER_GIST);
    expect(marks()).toEqual(["gist-own 2026-11", "gist-own 2026-12"]);
  });
});

describe("migration 0048 (既存の参照の埋め戻し)", () => {
  it("版ごとの参照から、Gist とアセットの組を重複なく埋める", () => {
    sqlite = new DatabaseSync(":memory:");
    const names = migrationNames();
    const at = names.findIndex((name) => name.startsWith("0048_"));
    expect(at).toBeGreaterThan(0);
    migrate(names.slice(0, at));
    sqlite.exec(
      `INSERT INTO blob_refs (gist_id, revision, sha256, created_at)
       VALUES ('${GIST}', 'r1', '${CAT}', 1), ('${GIST}', 'r2', '${CAT}', 2),
              ('${GIST}', 'r2', '${DOG}', 2), ('${OTHER_GIST}', 'r1', '${CAT}', 1)`
    );
    migrate(names.slice(at));
    expect(gistBlobs()).toEqual(["gist-other a", "gist-own a", "gist-own b"]);
  });
});
