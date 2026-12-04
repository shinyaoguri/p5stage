/**
 * 配信中の作品の一覧 (#205 / ADR 0037。トップの棚が使う)。
 *
 * 約束は 2 つ — **出すのは配信中の公開作品だけ**であることと、**部分インデックス
 * `sketches_live` (0021) に乗る**こと。どちらも SQL の中にある性質なので、Node 同梱の
 * SQLite (`node:sqlite`) に実際のマイグレーションをすべて当てて、本物の文を流して
 * 確かめる (D1 も SQLite)。索引に乗るかは `EXPLAIN QUERY PLAN` で見る — 乗らなければ
 * 作品の数だけ表を舐めることになり、一覧として静かに遅くなるだけで誰も気付かない。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { listLiveSketches } from "../src/lib/sketches/store";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** 流した文を覚えておく (`EXPLAIN QUERY PLAN` に回すため)。 */
let prepared: { sql: string; args: SQLInputValue[] }[] = [];

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => {
      prepared.push({ sql, args });
      return Promise.resolve({
        results: sqlite.prepare(sql).all(...args),
        success: true,
        meta: {},
      });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const OWNER = 7;
const REVISION = "e2e1111111111111111111111111111111111111";

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  prepared = [];
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // 番号の順に当てる (wrangler と同じ)。
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${OWNER}, 'author', NULL, 0, 0)`
  );
});

/** 作品を 1 件置く。既定は「配信中の公開作品」で、各テストは 1 か所だけ変える。 */
function insert(
  id: string,
  overrides: {
    visibility?: "public" | "unlisted";
    currentRevision?: string | null;
    gistDeletedAt?: number | null;
    liveSince?: number | null;
  } = {}
): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at, live_since)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
    )
    .run(
      id,
      OWNER,
      `gist-${id}`,
      id,
      overrides.visibility ?? "public",
      overrides.currentRevision === undefined
        ? REVISION
        : overrides.currentRevision,
      overrides.gistDeletedAt ?? null,
      overrides.liveSince === undefined ? 1_000 : overrides.liveSince
    );
}

describe("listLiveSketches", () => {
  it("配信中の公開作品を、配信が始まったのが新しい順に並べる", async () => {
    insert("older", { liveSince: 1_000 });
    insert("newer", { liveSince: 2_000 });

    const sketches = await listLiveSketches(db, 10);

    expect(sketches.map((sketch) => sketch.id)).toEqual(["newer", "older"]);
    expect(sketches[0]).toMatchObject({
      ownerLogin: "author",
      liveSince: 2_000,
      visibility: "public",
    });
  });

  it("配信していない作品は並べない", async () => {
    insert("idle", { liveSince: null });

    expect(await listLiveSketches(db, 10)).toEqual([]);
  });

  it("印が残っていても、限定公開・未保存・凍結の作品は並べない", async () => {
    // 立てる側 (`syncLiveSince`) が条件を持つので本来は起きない。一覧も印に頼らない。
    insert("unlisted", { visibility: "unlisted" });
    insert("unsaved", { currentRevision: null });
    insert("frozen", { gistDeletedAt: 1 });
    insert("shown");

    const sketches = await listLiveSketches(db, 10);

    expect(sketches.map((sketch) => sketch.id)).toEqual(["shown"]);
  });

  it("件数で切る", async () => {
    insert("a", { liveSince: 1 });
    insert("b", { liveSince: 2 });
    insert("c", { liveSince: 3 });

    const sketches = await listLiveSketches(db, 2);

    expect(sketches.map((sketch) => sketch.id)).toEqual(["c", "b"]);
  });

  it("部分インデックス sketches_live に乗り、並べ替えのための一時表を作らない", async () => {
    await listLiveSketches(db, 10);
    const query = prepared.at(-1);
    if (query === undefined) throw new Error("問い合わせが流れていません");

    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .all(...query.args)
      .map((row) => String(row.detail));

    expect(plan.some((detail) => detail.includes("sketches_live"))).toBe(true);
    // 索引の順に読めていれば、並べ替えは要らない。
    expect(plan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
  });
});
