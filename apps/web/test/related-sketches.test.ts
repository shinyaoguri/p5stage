/**
 * 作品ページの関連作品 (UI 刷新 U-5)。
 *
 * 約束は 3 つ — **出すのは公開作品だけ** (限定公開・未保存・凍結は数でも出さない)、
 * **同じ作品を 2 つの棚に出さない**、**空の棚は出さない**。前の 2 つは SQL の中に
 * ある性質なので、`live-sketches.test.ts` と同じく Node 同梱の SQLite に実際の
 * マイグレーションを当てて本物の文を流す。E2E は並列に走る他の spec が作品を
 * 増やすので、「この棚は空」の状態をここで固定する。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { loadRelatedShelves } from "../src/lib/sketches/related";
import {
  listOtherPublicSketchesByOwner,
  listPublicDerivatives,
  listPublicSketchesSharingTags,
} from "../src/lib/sketches/store";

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

/** 見ている作品の作者と、別の作者。 */
const AUTHOR = 7;
const OTHER = 8;
const SUBJECT = "subject";
const REVISION = "e2e1111111111111111111111111111111111111";

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  prepared = [];
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${AUTHOR}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
  );
  // 見ている作品。タグは 2 つ。
  insert(SUBJECT, { tags: ["circle", "noise"] });
});

/** 作品を 1 件置く。既定は「作者の公開作品」で、各テストは要る所だけ変える。 */
function insert(
  id: string,
  overrides: {
    owner?: number;
    visibility?: "public" | "unlisted";
    currentRevision?: string | null;
    gistDeletedAt?: number | null;
    forkedFrom?: string | null;
    updatedAt?: number;
    tags?: readonly string[];
  } = {}
): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at, forked_from_sketch_id)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    )
    .run(
      id,
      overrides.owner ?? AUTHOR,
      `gist-${id}`,
      id,
      overrides.visibility ?? "public",
      overrides.updatedAt ?? 0,
      overrides.currentRevision === undefined
        ? REVISION
        : overrides.currentRevision,
      overrides.gistDeletedAt ?? null,
      overrides.forkedFrom ?? null
    );
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
  );
  (overrides.tags ?? []).forEach((tag, position) => {
    sqlite
      .prepare(
        "INSERT INTO sketch_tags (sketch_id, tag, position) VALUES (?, ?, ?)"
      )
      .run(id, tag, position);
  });
}

const ids = (sketches: readonly { id: string }[]) =>
  sketches.map((sketch) => sketch.id);

/** 公開でない 3 つの形 (限定公開・未保存・凍結) を、渡した値で置く。 */
function insertHidden(
  prefix: string,
  base: Parameters<typeof insert>[1]
): void {
  insert(`${prefix}-unlisted`, { ...base, visibility: "unlisted" });
  insert(`${prefix}-unsaved`, { ...base, currentRevision: null });
  insert(`${prefix}-frozen`, { ...base, gistDeletedAt: 1 });
}

/** 最後に流した問い合わせの `EXPLAIN QUERY PLAN`。 */
function lastPlan(): string[] {
  const query = prepared.at(-1);
  if (query === undefined) throw new Error("問い合わせが流れていません");
  return sqlite
    .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    .all(...query.args)
    .map((row) => String(row.detail));
}

describe("listPublicDerivatives", () => {
  it("この作品から派生した公開作品を、新しい順に並べる (作者は問わない)", async () => {
    insert("older", { owner: OTHER, forkedFrom: SUBJECT, updatedAt: 1 });
    insert("newer", { forkedFrom: SUBJECT, updatedAt: 2 });
    insert("unrelated", { owner: OTHER });

    expect(ids(await listPublicDerivatives(db, SUBJECT, 10))).toEqual([
      "newer",
      "older",
    ]);
  });

  it("限定公開・未保存・凍結の派生は並べない", async () => {
    insertHidden("child", { owner: OTHER, forkedFrom: SUBJECT });

    expect(await listPublicDerivatives(db, SUBJECT, 10)).toEqual([]);
  });

  it("索引 sketches_forked_from に乗る", async () => {
    await listPublicDerivatives(db, SUBJECT, 10);

    expect(
      lastPlan().some((detail) => detail.includes("sketches_forked_from"))
    ).toBe(true);
  });
});

describe("listOtherPublicSketchesByOwner", () => {
  it("同じ作者の公開作品を、自分を除いて新しい順に並べる", async () => {
    insert("older", { updatedAt: 1 });
    insert("newer", { updatedAt: 2 });
    insert("someone-else", { owner: OTHER });

    expect(
      ids(await listOtherPublicSketchesByOwner(db, AUTHOR, SUBJECT, 10))
    ).toEqual(["newer", "older"]);
  });

  it("限定公開・未保存・凍結は並べない", async () => {
    insertHidden("mine", {});

    expect(
      await listOtherPublicSketchesByOwner(db, AUTHOR, SUBJECT, 10)
    ).toEqual([]);
  });

  it("自分の派生は派生の棚に任せて並べない (他の作品の派生は並べる)", async () => {
    insert("copy", { forkedFrom: SUBJECT });
    insert("parent");
    insert("copy-of-parent", { forkedFrom: "parent" });

    expect(
      ids(await listOtherPublicSketchesByOwner(db, AUTHOR, SUBJECT, 10)).sort()
    ).toEqual(["copy-of-parent", "parent"]);
  });

  it("索引 sketches_owner に乗る", async () => {
    await listOtherPublicSketchesByOwner(db, AUTHOR, SUBJECT, 10);

    expect(lastPlan().some((detail) => detail.includes("sketches_owner"))).toBe(
      true
    );
  });
});

describe("listPublicSketchesSharingTags", () => {
  it("タグのどれかが同じ、他の作者の公開作品を新しい順に並べる", async () => {
    insert("circle", { owner: OTHER, tags: ["circle"], updatedAt: 1 });
    insert("both", { owner: OTHER, tags: ["noise", "circle"], updatedAt: 2 });
    insert("untagged", { owner: OTHER });
    insert("other-tag", { owner: OTHER, tags: ["grid"] });

    // 2 つのタグが同じ作品も 1 度だけ出る。
    expect(
      ids(await listPublicSketchesSharingTags(db, SUBJECT, AUTHOR, 10))
    ).toEqual(["both", "circle"]);
  });

  it("同じ作者の作品は作者の棚に任せて並べない (自分自身も出ない)", async () => {
    insert("mine", { tags: ["circle"] });

    expect(
      await listPublicSketchesSharingTags(db, SUBJECT, AUTHOR, 10)
    ).toEqual([]);
  });

  it("タグを引き継いだ派生は派生の棚に任せて並べない", async () => {
    insert("child", { owner: OTHER, forkedFrom: SUBJECT, tags: ["circle"] });

    expect(
      await listPublicSketchesSharingTags(db, SUBJECT, AUTHOR, 10)
    ).toEqual([]);
  });

  it("限定公開・未保存・凍結は並べない", async () => {
    insertHidden("tagged", { owner: OTHER, tags: ["circle"] });

    expect(
      await listPublicSketchesSharingTags(db, SUBJECT, AUTHOR, 10)
    ).toEqual([]);
  });

  it("タグの無い作品には何も並べない", async () => {
    insert("bare", { owner: OTHER });
    insert("tagged", { owner: OTHER, tags: ["circle"] });

    expect(await listPublicSketchesSharingTags(db, "bare", OTHER, 10)).toEqual(
      []
    );
  });

  it("タグの表は索引で引き、表を頭から舐めない", async () => {
    await listPublicSketchesSharingTags(db, SUBJECT, AUTHOR, 10);

    // 作品の表の側は並びの索引 (sketches_public) から読み、タグの側は索引で突き合わせる。
    // `SCAN t` / `SCAN sketch_tags` が出たら、タグの数だけ表を舐めている。
    expect(
      lastPlan().filter((detail) => /^SCAN (t|sketch_tags)\b/.test(detail))
    ).toEqual([]);
  });
});

describe("loadRelatedShelves", () => {
  const subject = { id: SUBJECT, ownerId: AUTHOR, ownerLogin: "author" };

  it("3 つの棚を派生・同じ作者・同じタグの順に並べ、同じ作品を 2 度出さない", async () => {
    // 自分のコピー: 派生であり、同じ作者でもあり、タグも引き継いでいる。
    insert("copy", { forkedFrom: SUBJECT, tags: ["circle"] });
    insert("mine");
    insert("theirs", { owner: OTHER, tags: ["noise"] });

    const shelves = await loadRelatedShelves(db, subject, null, true);

    expect(
      shelves.map((shelf) => [
        shelf.kind,
        shelf.heading,
        shelf.cards.map((c) => c.title),
      ])
    ).toEqual([
      ["derivatives", "この作品の派生", ["copy"]],
      ["owner", "author の他の作品", ["mine"]],
      ["tag", "同じタグの作品", ["theirs"]],
    ]);
  });

  it("空の棚は出さず、3 つとも空なら空の配列を返す", async () => {
    expect(await loadRelatedShelves(db, subject, null, true)).toEqual([]);

    insert("theirs", { owner: OTHER, tags: ["circle"] });

    expect(
      (await loadRelatedShelves(db, subject, null, true)).map(
        (shelf) => shelf.kind
      )
    ).toEqual(["tag"]);
  });

  it("作者の棚が満ちているときだけ、作者のページへの「すべて見る」を付ける", async () => {
    insert("a", { updatedAt: 1 });
    insert("b", { updatedAt: 2 });

    const full = await loadRelatedShelves(db, subject, null, true, 2);
    expect(full.find((shelf) => shelf.kind === "owner")?.moreHref).toBe(
      "/@author"
    );

    const roomy = await loadRelatedShelves(db, subject, null, true, 3);
    expect(roomy.find((shelf) => shelf.kind === "owner")?.moreHref).toBeNull();
  });
});
