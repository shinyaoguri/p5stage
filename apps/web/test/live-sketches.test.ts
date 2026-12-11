/**
 * ライブ中の作品の一覧 (#205 / ADR 0037。トップの棚が使う)。
 *
 * 約束は 2 つ — **出すのはライブ中の公開作品だけ**であることと、**部分インデックス
 * `sketches_live` (0021) に乗る**こと。どちらも SQL の中にある性質なので、Node 同梱の
 * SQLite (`node:sqlite`) に実際のマイグレーションをすべて当てて、本物の文を流して
 * 確かめる (D1 も SQLite)。索引に乗るかは `EXPLAIN QUERY PLAN` で見る — 乗らなければ
 * 作品の数だけ表を舐めることになり、一覧として静かに遅くなるだけで誰も気付かない。
 *
 * 後半はそれを使うトップの棚 (`loadLiveShelf`) — 0 件なら棚ごと出さないこと。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { loadLiveShelf } from "../src/lib/home/live-shelf";
import { listLiveSketchIds, listLiveSketches } from "../src/lib/sketches/store";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** 流した文を覚えておく (`EXPLAIN QUERY PLAN` に回すため)。 */
let prepared: { sql: string; args: SQLInputValue[] }[] = [];

/**
 * `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。
 *
 * `rewrite` は流す文を書き換える (問い合わせが条件を落とした場合を真似るため)。
 */
function asD1(
  sqlite: DatabaseSync,
  rewrite: (sql: string) => string = (sql) => sql
): D1Database {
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
    prepare: (sql: string) => statement(rewrite(sql), []),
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

/** 作品を 1 件置く。既定は「ライブ中の公開作品」で、各テストは 1 か所だけ変える。 */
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
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
  );
}

describe("listLiveSketches", () => {
  it("ライブ中の公開作品を、ライブが始まったのが新しい順に並べる", async () => {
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

  it("ライブでない作品は並べない", async () => {
    insert("idle", { liveSince: null });

    expect(await listLiveSketches(db, 10)).toEqual([]);
  });

  it("フラグが残っていても、限定公開・未保存・凍結の作品は並べない", async () => {
    // 立てる側 (`syncLiveSince`) が条件を持つので本来は起きない。一覧もフラグに頼らない。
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

/**
 * 開いたままの一覧が、終わったライブの印を外すために引く ID (#428)。棚と同じ条件で、
 * 同じ索引に乗ることを確かめる — 食い違えば、棚に並んだカードの印を外してしまう。
 */
describe("listLiveSketchIds", () => {
  it("棚 (listLiveSketches) と同じ作品を、同じ順に返す", async () => {
    insert("older", { liveSince: 1_000 });
    insert("newer", { liveSince: 2_000 });
    insert("idle", { liveSince: null });
    insert("unlisted", { visibility: "unlisted" });
    insert("unsaved", { currentRevision: null });
    insert("frozen", { gistDeletedAt: 1 });

    const ids = await listLiveSketchIds(db, 10);

    expect(ids).toEqual(["newer", "older"]);
    expect(ids).toEqual(
      (await listLiveSketches(db, 10)).map((sketch) => sketch.id)
    );
  });

  it("件数で切る", async () => {
    insert("a", { liveSince: 1 });
    insert("b", { liveSince: 2 });
    insert("c", { liveSince: 3 });

    expect(await listLiveSketchIds(db, 2)).toEqual(["c", "b"]);
  });

  it("部分インデックス sketches_live に乗る", async () => {
    await listLiveSketchIds(db, 10);
    const query = prepared.at(-1);
    if (query === undefined) throw new Error("問い合わせが流れていません");

    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .all(...query.args)
      .map((row) => String(row.detail));

    expect(plan.some((detail) => detail.includes("sketches_live"))).toBe(true);
    expect(plan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
  });
});

/**
 * トップの棚 (第 3 段)。**0 件なら棚ごと出さない**ことはここで固定する — E2E は
 * 並列に走る他の spec がライブ中の作品を作るので、0 件の状態を作れない。
 */
describe("loadLiveShelf", () => {
  const ORIGIN = "https://assets.example";

  it("ライブ中の作品が無ければ null を返す (棚も見出しも出さない)", async () => {
    insert("idle", { liveSince: null });

    expect(await loadLiveShelf(db, 8, ORIGIN)).toBeNull();
  });

  it("作品が 1 件も無くても null を返す", async () => {
    expect(await loadLiveShelf(db, 8, ORIGIN)).toBeNull();
  });

  it("フラグが残っていても出せない作品しか無ければ null を返す", async () => {
    // 限定公開なのにフラグが残った行。一覧の条件で落ちるので、棚は空 = 出さない。
    insert("unlisted", { visibility: "unlisted" });

    expect(await loadLiveShelf(db, 8, ORIGIN)).toBeNull();
  });

  it("ライブ中の作品をカードにして、すべてにライブの印を付ける", async () => {
    insert("older", { liveSince: 1_000 });
    insert("newer", { liveSince: 2_000 });
    insert("idle", { liveSince: null });

    const cards = await loadLiveShelf(db, 8, ORIGIN);

    expect(cards?.map((card) => card.href)).toEqual([
      "/@author/newer",
      "/@author/older",
    ]);
    expect(cards?.every((card) => card.live)).toBe(true);
  });

  it("問い合わせが公開範囲の条件を落としても、印を出せない作品は並べない", async () => {
    // 出す側でも線を引く (`card.live`)。「ライブ」の棚に限定公開を誘い込まない (ADR 0011)。
    insert("unlisted", { visibility: "unlisted" });
    insert("shown");
    const leaky = asD1(sqlite, (sql) =>
      sql.replace("AND +s.visibility = 'public'", "")
    );

    const cards = await loadLiveShelf(leaky, 8, ORIGIN);

    // 書き換えが効いている (= 問い合わせは限定公開も返している) ことを先に確かめる。
    expect(prepared.at(-1)?.sql).not.toContain("+s.visibility");
    expect(cards?.map((card) => card.href)).toEqual(["/@author/shown"]);
  });

  it("件数で切る", async () => {
    insert("a", { liveSince: 1 });
    insert("b", { liveSince: 2 });

    const cards = await loadLiveShelf(db, 1, ORIGIN);

    expect(cards?.map((card) => card.href)).toEqual(["/@author/b"]);
  });
});
