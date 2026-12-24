/**
 * トップページの「タグから」の棚 (#453)。
 *
 * 約束は 3 つ — **作品の少ないタグは棚にしない**こと、**棚にしたタグはチップに重ねない**
 * こと、**限定公開の作品は棚に出ない**こと。問い合わせは本物の文を Node 同梱の SQLite
 * (`node:sqlite`) に流して確かめる (popular-tags.test.ts と同じ作り)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadTagShelves,
  MIN_SHELF_CARDS,
  TAG_SHELF_COUNT,
  TAG_SHELF_LIMIT,
} from "../src/lib/home/tag-shelves";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);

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
let serial = 0;

beforeEach(() => {
  serial = 0;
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

/** タグを付けた作品を `count` 件置く。既定は「一覧に出る公開作品」。 */
function insertTagged(
  tag: string,
  count: number,
  visibility: "public" | "unlisted" = "public"
): void {
  for (let i = 0; i < count; i++) {
    serial += 1;
    const id = `S${String(serial).padStart(15, "0")}`;
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            current_revision)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        OWNER,
        `gist-${id}`,
        `${tag}-${i}`,
        visibility,
        serial,
        REVISION
      );
    // 種は区切り済み (作品の顔がある — #679) として入れる。
    sqlite.exec(
      "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
    );
    sqlite
      .prepare(
        "INSERT INTO sketch_tags (sketch_id, tag, position) VALUES (?, ?, 0)"
      )
      .run(id, tag);
  }
}

describe("loadTagShelves", () => {
  it("人気の上位を、作品の多い順に棚にする", async () => {
    insertTagged("noise", MIN_SHELF_CARDS + 2);
    insertTagged("particles", MIN_SHELF_CARDS + 1);
    insertTagged("grid", MIN_SHELF_CARDS);

    const { shelves } = await loadTagShelves(db, null, true);

    expect(shelves.map((shelf) => shelf.tag)).toEqual([
      "noise",
      "particles",
      "grid",
    ]);
    expect(shelves[0]?.count).toBe(MIN_SHELF_CARDS + 2);
    expect(shelves[0]?.cards).toHaveLength(MIN_SHELF_CARDS + 2);
    expect(shelves[0]?.cards[0]?.href).toMatch(/^\/@author\//);
  });

  it("作品の少ないタグは棚にせず、チップに回す", async () => {
    insertTagged("noise", MIN_SHELF_CARDS);
    insertTagged("rare", MIN_SHELF_CARDS - 1);

    const { shelves, chips } = await loadTagShelves(db, null, true);

    expect(shelves.map((shelf) => shelf.tag)).toEqual(["noise"]);
    expect(chips).toEqual(["rare"]);
  });

  it("棚の数と 1 つの棚の作品の数で切り、棚にしたタグはチップに重ねない", async () => {
    insertTagged("a", TAG_SHELF_LIMIT + 3);
    insertTagged("b", TAG_SHELF_LIMIT + 2);
    insertTagged("c", TAG_SHELF_LIMIT + 1);
    insertTagged("d", TAG_SHELF_LIMIT);

    const { shelves, chips } = await loadTagShelves(db, null, true);

    expect(shelves).toHaveLength(TAG_SHELF_COUNT);
    expect(shelves.map((shelf) => shelf.cards.length)).toEqual([
      TAG_SHELF_LIMIT,
      TAG_SHELF_LIMIT,
      TAG_SHELF_LIMIT,
    ]);
    expect(chips).toEqual(["d"]);
  });

  it("限定公開の作品は数えず、棚にも出さない", async () => {
    insertTagged("secret", MIN_SHELF_CARDS, "unlisted");
    insertTagged("mixed", MIN_SHELF_CARDS - 1);
    insertTagged("mixed", 2, "unlisted");

    const { shelves, chips } = await loadTagShelves(db, null, true);

    expect(shelves).toEqual([]);
    expect(chips).toEqual(["mixed"]);
  });

  it("作品が無ければ棚もチップも無い", async () => {
    expect(await loadTagShelves(db, null, true)).toEqual({
      shelves: [],
      chips: [],
    });
  });
});
