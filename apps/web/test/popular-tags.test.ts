/**
 * よく使われているタグ (UI 刷新 U-4 のチップの行)。
 *
 * 約束は 2 つ — **数えるのは一覧に出る作品だけ**であることと、**並びが毎回同じ**で
 * あること (多い順、同数はタグの字順)。SQL の中にある性質なので、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーションをすべて当てて、本物の文を流して確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { popularTags } from "../src/lib/home/tag-shelves";
import { publicCards } from "../src/lib/sketches/public-cards";

import { listPopularTags } from "../src/lib/sketches/store";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite.prepare(sql).all(...args),
        success: true,
        meta: {},
      }),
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
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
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

/** 作品を 1 件置いてタグを付ける。既定は「一覧に出る公開作品」。 */
function insert(
  id: string,
  tags: readonly string[],
  overrides: {
    visibility?: "public" | "unlisted";
    currentRevision?: string | null;
    gistDeletedAt?: number | null;
  } = {}
): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at)
       VALUES (?, ?, ?, 'sketch', ?, 0, 0, ?, ?)`
    )
    .run(
      id,
      OWNER,
      `gist-${id}`,
      overrides.visibility ?? "public",
      overrides.currentRevision === undefined
        ? REVISION
        : overrides.currentRevision,
      overrides.gistDeletedAt ?? null
    );
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
  );
  tags.forEach((tag, position) => {
    sqlite
      .prepare(
        "INSERT INTO sketch_tags (sketch_id, tag, position) VALUES (?, ?, ?)"
      )
      .run(id, tag, position);
  });
}

describe("listPopularTags", () => {
  it.each([
    "visibility='unlisted'",
    "deleted_at=1",
    "gist_deleted_at=1",
    "published_listing_hold='template'",
  ])("失効後はタグと新着から外れる (%s)", async (change) => {
    insert("AAAAAAAAAAAAAAA1", ["visible"]);
    insert("AAAAAAAAAAAAAAA2", ["private"], { visibility: "unlisted" });
    const values = new Map<string, Response>();
    const cache = {
      match: async (key: Request) => values.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => {
        values.set(key.url, response);
      },
    };
    vi.stubGlobal("caches", { default: cache });
    try {
      const cards = () => publicCards(db, null, true, 24);
      expect(await popularTags(db)).toEqual([{ tag: "visible", count: 1 }]);
      expect((await cards()).cards.map((card) => card.id)).toEqual([
        "AAAAAAAAAAAAAAA1",
      ]);
      expect(values.size).toBe(2);
      for (const value of values.values()) {
        expect(value.headers.get("Cache-Control")).toBe("public, max-age=60");
        expect(await value.clone().text()).not.toMatch(
          /private|gist-|AAAAAAAAAAAAAAA2/
        );
      }
      sqlite.exec(
        "UPDATE sketches SET " + change + " WHERE id='AAAAAAAAAAAAAAA1'"
      );
      values.clear();
      expect(await popularTags(db)).toEqual([]);
      expect((await cards()).cards).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("付いた公開作品の多い順に、同数はタグの字順に並べる", async () => {
    insert("AAAAAAAAAAAAAAA1", ["noise", "particles"]);
    insert("AAAAAAAAAAAAAAA2", ["noise", "3d"]);
    insert("AAAAAAAAAAAAAAA3", ["noise", "particles", "art"]);

    expect(await listPopularTags(db, 10)).toEqual([
      { tag: "noise", count: 3 },
      { tag: "particles", count: 2 },
      { tag: "3d", count: 1 },
      { tag: "art", count: 1 },
    ]);
  });

  it("件数で切る", async () => {
    insert("AAAAAAAAAAAAAAA1", ["a", "b", "c"]);
    insert("AAAAAAAAAAAAAAA2", ["a", "b"]);

    expect(await listPopularTags(db, 2)).toEqual([
      { tag: "a", count: 2 },
      { tag: "b", count: 2 },
    ]);
  });

  it("限定公開・未保存・凍結した作品のタグは数えない", async () => {
    insert("AAAAAAAAAAAAAAA1", ["shared"]);
    insert("AAAAAAAAAAAAAAA2", ["shared", "secret"], {
      visibility: "unlisted",
    });
    insert("AAAAAAAAAAAAAAA3", ["shared", "draft"], { currentRevision: null });
    insert("AAAAAAAAAAAAAAA4", ["shared", "frozen"], { gistDeletedAt: 1 });

    // 一覧に出ない作品にだけ付いたタグは並ばず、件数にも入らない。
    expect(await listPopularTags(db, 10)).toEqual([
      { tag: "shared", count: 1 },
    ]);
  });

  it("公開作品が無ければ空", async () => {
    insert("AAAAAAAAAAAAAAA1", ["secret"], { visibility: "unlisted" });

    expect(await listPopularTags(db, 10)).toEqual([]);
  });
});
