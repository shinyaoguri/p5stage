/**
 * 人気順の一覧の問い合わせ (`listTrendingSketches` — #201 / ADR 0033 の決定 5)。
 *
 * 約束は 4 つ — スコアの高い順 (同点は id の降順) に並ぶこと、スコアが 0 の作品と
 * 一覧に出ない作品を並べないこと、続きのページが**作品 ID だけ**のカーソルで境目を
 * またいで抜けも重なりも無く引けること、境目の作品が人気順に無ければ `null` を返す
 * こと。行の比較 (`(score, id) < (SELECT …)`) は SQL の中にあるので、Node 同梱の
 * SQLite (`node:sqlite`) に**全部の**マイグレーションを当てて本物の文を流す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { listTrendingSketches } from "../src/lib/sketches/store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => {
    const all = () => ({
      results: sqlite
        .prepare(sql)
        .all(...args)
        .map((row) => ({ ...row })),
    });
    return {
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      all: () => Promise.resolve(all()),
      runAll: all,
    };
  };

  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: { runAll(): unknown }[]) =>
      Promise.resolve(statements.map((entry) => entry.runAll())),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (1, 'author', NULL, 0, 0)`
  );
});

interface Seed {
  readonly id: string;
  readonly score: number;
  readonly visibility?: "public" | "unlisted";
  readonly revision?: string | null;
  readonly frozen?: boolean;
}

function insert(seed: Seed): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at, trending_score)
       VALUES (?, 1, ?, ?, 0, 0, ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.id,
      seed.visibility ?? "public",
      seed.revision === undefined ? "rev1" : seed.revision,
      seed.frozen === true ? 1 : null,
      seed.score
    );
}

function ids(page: { items: readonly { id: string }[] } | null): string[] {
  return page === null ? [] : page.items.map((item) => item.id);
}

describe("listTrendingSketches", () => {
  it("スコアの高い順に並べ、同点は id の降順", async () => {
    insert({ id: "Low0000000000000", score: 0.1 });
    insert({ id: "High000000000000", score: 2 });
    insert({ id: "TieA000000000000", score: 0.5 });
    insert({ id: "TieB000000000000", score: 0.5 });

    const page = await listTrendingSketches(db, 10);

    expect(ids(page)).toEqual([
      "High000000000000",
      "TieB000000000000",
      "TieA000000000000",
      "Low0000000000000",
    ]);
    expect(page?.next).toBeNull();
    expect(page?.items[0]?.ownerLogin).toBe("author");
  });

  it("スコアが 0 の作品と、一覧に出ない作品は並べない", async () => {
    insert({ id: "Listed0000000000", score: 1 });
    insert({ id: "Zero000000000000", score: 0 });
    insert({ id: "Unlisted00000000", score: 1, visibility: "unlisted" });
    insert({ id: "Unsaved000000000", score: 1, revision: null });
    insert({ id: "Frozen0000000000", score: 1, frozen: true });

    expect(ids(await listTrendingSketches(db, 10))).toEqual([
      "Listed0000000000",
    ]);
  });

  it("作品が無ければ空のページ", async () => {
    const page = await listTrendingSketches(db, 10);
    expect(page).toEqual({ items: [], next: null });
  });

  it("続きは ID のカーソルで、同点の境目をまたいでも抜けも重なりも無い", async () => {
    // 5 件のうち 3 件が同点。1 ページ 2 件で切ると、境目が同点の塊の中に来る。
    insert({ id: "A000000000000000", score: 3 });
    insert({ id: "B000000000000000", score: 1 });
    insert({ id: "C000000000000000", score: 1 });
    insert({ id: "D000000000000000", score: 1 });
    insert({ id: "E000000000000000", score: 0.5 });

    const first = await listTrendingSketches(db, 2);
    expect(ids(first)).toEqual(["A000000000000000", "D000000000000000"]);
    expect(first?.next?.id).toBe("D000000000000000");

    const second = await listTrendingSketches(db, 2, first?.next?.id ?? null);
    expect(ids(second)).toEqual(["C000000000000000", "B000000000000000"]);

    const third = await listTrendingSketches(db, 2, second?.next?.id ?? null);
    expect(ids(third)).toEqual(["E000000000000000"]);
    expect(third?.next).toBeNull();
  });

  it("境目の作品が無い・スコアが 0 なら null", async () => {
    insert({ id: "Listed0000000000", score: 1 });
    insert({ id: "Zero000000000000", score: 0 });

    expect(await listTrendingSketches(db, 10, "NoSuchSketch0000")).toBeNull();
    expect(await listTrendingSketches(db, 10, "Zero000000000000")).toBeNull();
  });

  it("境目の作品が一覧から外れても、スコアが残っていれば続きを引ける", async () => {
    // 限定公開へ変えた直後 (次の Cron がスコアを 0 に戻すまで)。
    insert({ id: "A000000000000000", score: 3 });
    insert({ id: "B000000000000000", score: 2, visibility: "unlisted" });
    insert({ id: "C000000000000000", score: 1 });

    expect(ids(await listTrendingSketches(db, 10, "B000000000000000"))).toEqual(
      ["C000000000000000"]
    );
  });
});
