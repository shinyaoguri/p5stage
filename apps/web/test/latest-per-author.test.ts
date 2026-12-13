/**
 * 新着の作者ごとの間引き (`LATEST_PER_AUTHOR_WINDOW` — #449 / ADR 0068)。
 *
 * 約束は 3 つ。
 *
 * - 新着では、同じ作者・同じ区切りの作品は最新の 1 件だけが出る。作者ページには全部出る
 * - 隠すのは一覧に載る作品だけ。限定公開・未保存・凍結・削除した作品は、ほかを隠さない
 * - 行ごとに決まる条件なので、ページ送りで抜けも重複も出ない
 *
 * 条件は SQL の中にあるので、`listed-sketches.test.ts` と同じく Node 同梱の SQLite に全部の
 * マイグレーションを当てて本物の文を流す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { LATEST_WINDOW_MS } from "../src/lib/sketches/listed";
import {
  listPublicSketches,
  listPublicSketchesByOwner,
} from "../src/lib/sketches/store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => ({ ...row })),
      }),
  });

  return {
    prepare: (sql: string) => {
      lastQuery = sql;
      return statement(sql, []);
    },
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const ALICE = 1;
const BOB = 2;

/** ある区切りの先頭の時刻。種の時刻はここからの差で書く。 */
const HOUR = 100 * LATEST_WINDOW_MS;

interface Seed {
  readonly id: string;
  readonly owner: number;
  readonly at: number;
  readonly visibility?: "public" | "unlisted";
  readonly unsaved?: boolean;
  readonly frozen?: boolean;
  readonly deleted?: boolean;
}

let lastQuery: string;
let sqlite: DatabaseSync;
let db: D1Database;

function insert(seed: Seed): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.owner,
      `gist-${seed.id}`,
      seed.id,
      seed.visibility ?? "public",
      seed.at,
      seed.unsaved === true ? null : "rev1",
      seed.frozen === true ? 1 : null,
      seed.deleted === true ? 2 : null
    );
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
  );
}

async function latestIds(limit = 50): Promise<string[]> {
  return (await listPublicSketches(db, limit)).items.map((item) => item.id);
}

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
     VALUES (1, 'alice', NULL, 0, 0),
            (2, 'bob', NULL, 0, 0)`
  );
});

describe("新着の作者ごとの間引き", () => {
  it("統計なしでも同じ作者の更新時刻を上下限で絞る", async () => {
    await listPublicSketches(db, 24);
    const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + lastQuery).all(25);
    expect(plan.map((row) => row.detail)).toContainEqual(
      expect.stringMatching(
        /SEARCH t USING INDEX sketches_owner .*owner_id=\? AND updated_at>\? AND updated_at<\?/
      )
    );
  });
  it("同じ作者・同じ区切りの作品は、最新の 1 件だけが新着に出る (作者ページには全部出る)", async () => {
    insert({ id: "AliceA0000000000", owner: ALICE, at: HOUR + 1 });
    insert({ id: "AliceB0000000000", owner: ALICE, at: HOUR + 2 });
    insert({ id: "AliceC0000000000", owner: ALICE, at: HOUR + 3 });

    expect(await latestIds()).toEqual(["AliceC0000000000"]);

    const own = await listPublicSketchesByOwner(db, ALICE, 50);
    expect(own.items.map((item) => item.id)).toEqual([
      "AliceC0000000000",
      "AliceB0000000000",
      "AliceA0000000000",
    ]);
  });

  it("別の作者どうしは隠し合わない", async () => {
    insert({ id: "AliceA0000000000", owner: ALICE, at: HOUR + 1 });
    insert({ id: "AliceB0000000000", owner: ALICE, at: HOUR + 3 });
    insert({ id: "BobA000000000000", owner: BOB, at: HOUR + 2 });

    expect(await latestIds()).toEqual(["AliceB0000000000", "BobA000000000000"]);
  });

  it("区切りの境目の前後は別の区切りとして両方出る", async () => {
    insert({ id: "Before0000000000", owner: ALICE, at: HOUR - 1 });
    insert({ id: "After00000000000", owner: ALICE, at: HOUR });

    expect(await latestIds()).toEqual(["After00000000000", "Before0000000000"]);
  });

  it("区切りの末尾と先頭は同じ区切り", async () => {
    insert({ id: "First00000000000", owner: ALICE, at: HOUR });
    insert({
      id: "Last000000000000",
      owner: ALICE,
      at: HOUR + LATEST_WINDOW_MS - 1,
    });

    expect(await latestIds()).toEqual(["Last000000000000"]);
  });

  it("同じ時刻なら、並びの先頭 (ID の大きい方) を残す", async () => {
    insert({ id: "SameA00000000000", owner: ALICE, at: HOUR + 5 });
    insert({ id: "SameB00000000000", owner: ALICE, at: HOUR + 5 });

    expect(await latestIds()).toEqual(["SameB00000000000"]);
  });

  it.each([
    ["限定公開", { visibility: "unlisted" }],
    ["未保存", { unsaved: true }],
    ["凍結", { frozen: true }],
    ["削除", { deleted: true }],
  ] as const)("%s の新しい作品は、古い公開作品を隠さない", async (_, flags) => {
    insert({ id: "Old0000000000000", owner: ALICE, at: HOUR + 1 });
    insert({ id: "Hidden0000000000", owner: ALICE, at: HOUR + 2, ...flags });

    expect(await latestIds()).toEqual(["Old0000000000000"]);
  });

  it("ページ送りで抜けも重複も出ない", async () => {
    // ALICE は 4 つの区切りに 2 件ずつ、BOB は区切りごとに 1 件。新着に出るのは各区切りの
    // ALICE の新しい方と BOB で、計 8 件。
    for (let hour = 0; hour < 4; hour += 1) {
      const base = HOUR + hour * LATEST_WINDOW_MS;
      insert({
        id: `AliceOld${String(hour)}0000000`,
        owner: ALICE,
        at: base + 1,
      });
      insert({
        id: `AliceNew${String(hour)}0000000`,
        owner: ALICE,
        at: base + 3,
      });
      insert({
        id: `BobOnly${String(hour)}00000000`,
        owner: BOB,
        at: base + 2,
      });
    }

    const all = await latestIds();
    expect(all).toHaveLength(8);
    expect(all.filter((id) => id.startsWith("AliceOld"))).toEqual([]);

    const seen: string[] = [];
    let page = await listPublicSketches(db, 3);
    seen.push(...page.items.map((item) => item.id));
    while (page.next !== null) {
      page = await listPublicSketches(db, 3, page.next);
      seen.push(...page.items.map((item) => item.id));
    }
    expect(seen).toEqual(all);
  });
});
