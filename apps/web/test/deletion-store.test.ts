/**
 * 作品を消す書き込み (`deleteSketch` — #387 / ADR 0060)。
 *
 * 凍結していない作品も消せるようになったので、tombstone (削除済みを示す行) は
 * 「Gist が GitHub に残っている」「ライブ中だった」作品にも立つ。約束は次のとおり。
 *
 * - 凍結していない作品も、持ち主なら tombstone になる。他人には立てられない
 * - tombstone は配る版とライブのフラグを持たない (R2 のコピーは消える。ライブのフラグが
 *   残ると一覧に出る)
 * - 削除と競合して後から着地した保存は、tombstone の版を進めない
 * - tombstone は「Gist から引く」で返らず、tombstone であることは別に分かる (取り込みの
 *   エンドポイントが断るため)
 *
 * SQL の中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを
 * すべて当てて、本物の文を流して確かめる (`thumbnail-store.test.ts` と同じ形)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  deleteSketch,
  getSketch,
  getSketchByGistId,
  isGistOfDeletedSketch,
  setCurrentRevision,
} from "../src/lib/sketches/store";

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
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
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
const OTHER = 8;
const SKETCH = "AAAAAAAAAAAAAAAA";
const GIST = "gist0000000000000000000000000000";
const REV1 = "1111111111111111111111111111111111111111";
const REV2 = "2222222222222222222222222222222222222222";
/** 雛形でも派生元のままでもない版の判定 (#450)。ここでは一覧の判定を見ない。 */
const EDITED = { fingerprint: "edited", template: false } as const;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${OWNER}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
  );
  // Gist が生きていて (凍結していない)、ライブ中の公開作品。
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, live_since)
       VALUES (?, ?, ?, 'sketch', 'public', 0, 0, ?, 5)`
    )
    .run(SKETCH, OWNER, GIST, REV1);
});

function row(): Record<string, unknown> {
  return sqlite
    .prepare(
      `SELECT deleted_at, gist_id, title, current_revision, live_since
         FROM sketches WHERE id = ?`
    )
    .get(SKETCH) as Record<string, unknown>;
}

describe("deleteSketch", () => {
  it("凍結していない作品も持ち主なら tombstone になり、Gist ID を返す", async () => {
    expect(await deleteSketch(db, SKETCH, OWNER, 100)).toBe(GIST);
    expect(row()).toMatchObject({ deleted_at: 100, gist_id: GIST, title: "" });
    expect(await getSketch(db, SKETCH)).toBeNull();
  });

  it("tombstone は配る版とライブのフラグを持たない", async () => {
    await deleteSketch(db, SKETCH, OWNER, 100);
    expect(row()).toMatchObject({ current_revision: null, live_since: null });
  });

  it("他人には消せない (何も書かない)", async () => {
    expect(await deleteSketch(db, SKETCH, OTHER, 100)).toBeNull();
    expect(row()).toMatchObject({ deleted_at: null, title: "sketch" });
  });

  it("二度目は何も消さず null を返す", async () => {
    await deleteSketch(db, SKETCH, OWNER, 100);
    expect(await deleteSketch(db, SKETCH, OWNER, 200)).toBeNull();
    expect(row()).toMatchObject({ deleted_at: 100 });
  });

  it("削除の後に着地した保存は、tombstone の版を進めない", async () => {
    await deleteSketch(db, SKETCH, OWNER, 100);
    await setCurrentRevision(db, SKETCH, REV2, null, 150, EDITED);
    expect(row()).toMatchObject({ current_revision: null });
  });

  it("tombstone は Gist から引けず、tombstone であることは別に分かる", async () => {
    expect(await getSketchByGistId(db, GIST)).not.toBeNull();
    expect(await isGistOfDeletedSketch(db, GIST)).toBe(false);

    await deleteSketch(db, SKETCH, OWNER, 100);

    expect(await getSketchByGistId(db, GIST)).toBeNull();
    expect(await isGistOfDeletedSketch(db, GIST)).toBe(true);
  });
});
