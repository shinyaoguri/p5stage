/**
 * 一覧に並べる作品の条件 (`lib/sketches/listed.ts` — #225)。
 *
 * 約束は 2 つ。
 *
 * - **どの一覧にも、出る作品しか出ない。** 限定公開・未保存・凍結・tombstone の作品は、新着・
 *   ユーザー・タグ・検索・いいね・ライブ・関連作品・タグの集計・プロフィールのどこにも出ない
 *   (例外は 2 つ: 本人にだけ見せるいいねの一覧には、凍結した作品も出す — #224。本人にだけ返す
 *   限定公開の一覧 (`OWN_UNLISTED_SKETCH`) は逆向きで、本人の限定公開だけを出す — #426)
 *   (限定公開は URL の推測困難性だけが防御 — ADR 0011)
 * - **どの一覧も、条件を断片から取っている。** 断片を「常に真」へ書き換えると、出ない種が
 *   すべて出てくる。手で条件を書き並べた一覧があれば、書き換えが効かずにここで落ちる
 *
 * 条件は SQL の中にあるので、Node 同梱の SQLite (`node:sqlite`) に**全部の**マイグレーションを
 * 当てて本物の文を流す (`live-sketches.test.ts` と同じ形)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  LATEST_PER_AUTHOR_WINDOW,
  LISTED_SKETCH,
  LISTED_SKETCH_INCLUDING_FROZEN,
  LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX,
  OWN_UNLISTED_SKETCH,
} from "../src/lib/sketches/listed";
import { listLikedSketches } from "../src/lib/sketches/reactions-store";
import { parseSearchQuery } from "../src/lib/sketches/search";
import {
  getPublicSketchSummary,
  listLiveSketches,
  listOtherPublicSketchesByOwner,
  listPopularTags,
  listPublicSketches,
  listPublicSketchesByOwner,
  listPublicSketchesByTag,
  listPublicSketchesSharingTags,
  listUnlistedSketchesByOwner,
  searchPublicSketches,
} from "../src/lib/sketches/store";
import { loadSketchLineage } from "../src/lib/sketches/lineage";
import {
  countPublicSketchesByOwner,
  countUnlistedSketchesByOwner,
  listTimelineSketchesByOwner,
  listTopTagsByOwner,
} from "../src/lib/users/profile";

/**
 * `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。`rewrite` は流す前に文を書き換える
 * (断片を外した「漏れる」問い合わせを作るため)。
 */
function asD1(
  sqlite: DatabaseSync,
  rewrite: (sql: string) => string = (sql) => sql
): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(rewrite(sql))
          .all(...args)
          .map((row) => ({ ...row })),
      }),
    first: () => {
      const row = sqlite.prepare(rewrite(sql)).get(...args);
      return Promise.resolve(row === undefined ? null : { ...row });
    },
  });

  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

/**
 * 断片を「常に真」へ。索引を外す版を先に置き換える (素の断片を中に含むため)。
 *
 * 新着の作者ごとの間引き (#449) も外す。種はどれも同じ作者・同じ時刻なので、残すと
 * 間引きが種を隠し、一覧の条件を外したときに漏れるかどうかが見えなくなる。間引き自体は
 * `latest-per-author.test.ts` が見る。
 */
function withoutListedCondition(sql: string): string {
  return sql
    .replaceAll(LATEST_PER_AUTHOR_WINDOW, "1")
    .replaceAll(LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX, "1")
    .replaceAll(LISTED_SKETCH_INCLUDING_FROZEN, "1")
    .replaceAll(LISTED_SKETCH, "1")
    .replaceAll(OWN_UNLISTED_SKETCH, "1");
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const AUTHOR = 1;
const LIKER = 2;
const OTHER = 3;

/** 種の派生元 (OTHER の作品)。派生の一覧を引く鍵。 */
const ORIGIN = "Origin0000000000";
/** 種とタグを共有する OTHER の作品。関連作品の一覧を引く鍵。 */
const ANCHOR = "Anchor0000000000";

const LISTED = "Listed0000000000";

/** 種。`LISTED` だけが一覧に出る。ほかはどれか 1 つの条件で外れる。 */
const SEEDS = [
  { id: LISTED },
  { id: "Unlisted00000000", visibility: "unlisted" },
  { id: "Unsaved000000000", revision: null },
  { id: "Frozen0000000000", frozen: true },
  // 本物の tombstone は凍結した作品にしか立たないが、凍結の条件が兼ねることに頼らないよう
  // 削除のフラグだけを立てる (種はどれも、ちょうど 1 つの条件で外れる)。
  { id: "Tombstone0000000", deleted: true },
  // 中身が雛形・派生元のまま (#450 / ADR 0084)。本人と URL からは見えるが一覧には出ない。
  { id: "Template00000000", hold: "template" },
  { id: "UnchangedFork000", hold: "unchanged_fork" },
  // 運営の処分 (#451 / ADR 0085)。通報がたまって仮に外している・運営が外すと決めた。
  { id: "ModPending000000", moderation: "pending" },
  { id: "ModHidden0000000", moderation: "hidden" },
] as const satisfies readonly Seed[];

const SEED_IDS: readonly string[] = SEEDS.map((seed) => seed.id);

interface Seed {
  readonly id: string;
  readonly owner?: number;
  readonly visibility?: "public" | "unlisted";
  readonly revision?: string | null;
  readonly frozen?: boolean;
  readonly deleted?: boolean;
  readonly forkedFrom?: string | null;
  readonly hold?: "template" | "unchanged_fork";
  readonly moderation?: "pending" | "hidden";
}

let sqlite: DatabaseSync;
let db: D1Database;
let leaky: D1Database;

function insert(seed: Seed): void {
  const revision = seed.revision === undefined ? "rev1" : seed.revision;
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, gist_deleted_at, deleted_at, forked_from_sketch_id,
          live_since, listing_hold, moderation_hold)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      seed.id,
      seed.owner ?? AUTHOR,
      `gist-${seed.id}`,
      `kaleidoscope ${seed.id}`,
      seed.visibility ?? "public",
      revision,
      seed.frozen === true ? 1 : null,
      seed.deleted === true ? 2 : null,
      seed.forkedFrom === undefined ? ORIGIN : seed.forkedFrom,
      seed.hold ?? null,
      seed.moderation ?? null
    );
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    `UPDATE sketches SET published_revision = current_revision,
                         published_listing_hold = listing_hold
      WHERE published_revision IS NULL`
  );
  sqlite
    .prepare(
      `INSERT INTO sketch_tags (sketch_id, tag, position) VALUES (?, 'kaleido', 0)`
    )
    .run(seed.id);
  sqlite
    .prepare(
      `INSERT INTO sketch_reactions (sketch_id, user_id, kind, created_at)
       VALUES (?, ?, 'like', 1)`
    )
    .run(seed.id, LIKER);
  // 未保存の種にも Gist の版を置く (年表は版の表と結ぶので、無いと条件より先に外れる)。
  sqlite
    .prepare(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, 'rev1', 1)`
    )
    .run(`gist-${seed.id}`);
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  leaky = asD1(sqlite, withoutListedCondition);
  for (const name of readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (1, 'author', NULL, 0, 0),
            (2, 'liker', NULL, 0, 0),
            (3, 'other', NULL, 0, 0)`
  );
  insert({ id: ORIGIN, owner: OTHER, forkedFrom: null });
  insert({ id: ANCHOR, owner: OTHER, forkedFrom: null });
  for (const seed of SEEDS) insert(seed);
});

it("Markdown の概要も一覧と同じ条件で絞る。本文や Gist の ID は取得しない", async () => {
  for (const id of SEED_IDS) {
    const result = await getPublicSketchSummary(db, id);
    if (id === LISTED) {
      expect(result).toEqual({
        login: "author",
        title: "kaleidoscope " + LISTED,
        description: "",
      });
    } else {
      expect(result).toBeNull();
      expect(await getPublicSketchSummary(leaky, id)).not.toBeNull();
    }
  }
});

const search = parseSearchQuery("kaleidoscope");
const MATCH = search.kind === "ok" ? search.match : "";

/** 作品を並べる一覧。どれも種を 5 つとも引き当てる鍵で呼ぶ。 */
const LISTS: readonly [
  string,
  (db: D1Database) => Promise<readonly { readonly id: string }[]>,
][] = [
  ["新着", async (d) => (await listPublicSketches(d, 50)).items],
  [
    "ユーザーの作品",
    async (d) => (await listPublicSketchesByOwner(d, AUTHOR, 50)).items,
  ],
  [
    "タグ",
    async (d) => (await listPublicSketchesByTag(d, "kaleido", 50)).items,
  ],
  ["検索", async (d) => (await searchPublicSketches(d, MATCH, 50)).items],
  ["ライブ", (d) => listLiveSketches(d, 50)],
  [
    "同じ作者のほかの作品",
    (d) => listOtherPublicSketchesByOwner(d, AUTHOR, ANCHOR, 50),
  ],
  [
    "タグの近い作品",
    (d) => listPublicSketchesSharingTags(d, ANCHOR, OTHER, 50),
  ],
  [
    "プロフィールの年表",
    async (d) =>
      (await listTimelineSketchesByOwner(d, AUTHOR, 0)).map(
        (entry) => entry.work
      ),
  ],
];

function seedIds(items: readonly { readonly id: string }[]): string[] {
  return items.map((item) => item.id).filter((id) => SEED_IDS.includes(id));
}

describe("一覧に並べる作品の条件", () => {
  // 系譜は「開ける作品」の条件で辿ってから選ぶので、断片を外す検査には入れない
  // (見えない作品の扱いは `sketch-lineage.test.ts`)。
  it("派生の系譜: 出るのは一覧に並べる作品だけ", async () => {
    const lineage = await loadSketchLineage(db, ORIGIN, null, true);
    expect(
      seedIds(lineage?.root.children.map(({ work }) => work.card) ?? [])
    ).toEqual([LISTED]);
  });

  it.each(LISTS)(
    "%s: 出るのは公開・保存済み・凍結していない・雛形のままでない作品だけ",
    async (_, list) => {
      expect(seedIds(await list(db))).toEqual([LISTED]);
    }
  );

  it.each(LISTS)(
    "%s: 条件は断片から取っている (外すと出ない種がすべて出る)",
    async (_, list) => {
      expect(seedIds(await list(leaky)).sort()).toEqual([...SEED_IDS].sort());
    }
  );

  // 本人にだけ見せる一覧なので、凍結した作品も印を付けて出す (#224)。いいねを付けた人が
  // 一覧から辿って外せるようにする (#213)。限定公開・未保存・tombstone は出さない。
  // 雛形・派生元のままの作品も出す (#450)。いいねを付けた本人が辿れなくなる方が困る。
  // 運営が外した作品も同じ (#451)。外したのは新しく探す対象からで、URL からは開ける。
  it("いいねした作品: 凍結した作品と、一覧からだけ外した作品も出る (ほかの条件は同じ)", async () => {
    const liked = async (d: D1Database) =>
      seedIds((await listLikedSketches(d, LIKER, 50)).items).sort();

    expect(await liked(db)).toEqual(
      [
        LISTED,
        "Frozen0000000000",
        "Template00000000",
        "UnchangedFork000",
        "ModPending000000",
        "ModHidden0000000",
      ].sort()
    );
    expect(await liked(leaky)).toEqual([...SEED_IDS].sort());
  });

  it("プロフィールの件数とタグは、出る作品だけを数える", async () => {
    expect(await countPublicSketchesByOwner(db, AUTHOR)).toBe(1);
    expect(await listTopTagsByOwner(db, AUTHOR, 10)).toEqual([
      { tag: "kaleido", count: 1 },
    ]);

    expect(await countPublicSketchesByOwner(leaky, AUTHOR)).toBe(SEEDS.length);
    expect(await listTopTagsByOwner(leaky, AUTHOR, 10)).toEqual([
      { tag: "kaleido", count: SEEDS.length },
    ]);
  });

  it("よく使われているタグは、出る作品だけを数える", async () => {
    // 種のほかに ORIGIN と ANCHOR (どちらも出る作品) が同じタグを持つ。
    expect(await listPopularTags(db, 10)).toEqual([
      { tag: "kaleido", count: 3 },
    ]);
    expect(await listPopularTags(leaky, 10)).toEqual([
      { tag: "kaleido", count: SEEDS.length + 2 },
    ]);
  });
});

describe("最初の編集の回の途中の作品 (#679 / ADR 0108)", () => {
  /** 公開・保存済みだが、まだ一度も区切りが付いていない (顔の無い) 作品を置く。 */
  function insertUnsealed(id: string, liveSince: number | null): void {
    insert({ id });
    sqlite
      .prepare(
        "UPDATE sketches SET published_revision = NULL, live_since = ? WHERE id = ?"
      )
      .run(liveSince, id);
  }

  it("ライブでなければ並べない (作者以外にはまだ中身が無い)", async () => {
    insertUnsealed("UnsealedQuiet000", null);
    const ids = (await listPublicSketches(db, 50)).items.map((item) => item.id);
    expect(ids).not.toContain("UnsealedQuiet000");
  });

  it("ライブ中なら並べる (カードも作品ページも作者の最新を出す)", async () => {
    insertUnsealed("UnsealedLive0000", 5);
    const ids = (await listPublicSketches(db, 50)).items.map((item) => item.id);
    expect(ids).toContain("UnsealedLive0000");
    expect((await listLiveSketches(db, 50)).map((item) => item.id)).toContain(
      "UnsealedLive0000"
    );
  });
});

describe("プロフィールの年表に渡す保存時刻", () => {
  it("範囲の前に作った作品も範囲内の保存で取得し、最初の保存と範囲内の保存を分けて返す", async () => {
    // LISTED は時刻 1 に最初の保存がある (種)。範囲 (400 以降) に 2 回保存する。
    const insertRevision = sqlite.prepare(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)`
    );
    insertRevision.run(`gist-${LISTED}`, "rev2", 500);
    insertRevision.run(`gist-${LISTED}`, "rev3", 900);
    sqlite
      .prepare("UPDATE sketches SET created_at = 1 WHERE id = ?")
      .run(LISTED);

    const entries = await listTimelineSketchesByOwner(db, AUTHOR, 400);

    expect(entries.map((entry) => entry.work.id)).toEqual([LISTED]);
    expect(entries[0]?.firstSavedAt).toBe(1);
    expect([...(entries[0]?.savedAt ?? [])].sort((a, b) => a - b)).toEqual([
      500, 900,
    ]);
  });

  it("古い版を片付けた作品も、最初の保存は作品を作った時刻で見る (#700)", async () => {
    // 台帳には最新 N 版しか残らない (ADR 0109)。最古の行は最初の保存ではない。
    sqlite
      .prepare("DELETE FROM gist_revisions WHERE gist_id = ?")
      .run(`gist-${LISTED}`);
    sqlite
      .prepare(
        `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, 'rev9', 500)`
      )
      .run(`gist-${LISTED}`);
    sqlite
      .prepare("UPDATE sketches SET created_at = 3 WHERE id = ?")
      .run(LISTED);

    const entries = await listTimelineSketchesByOwner(db, AUTHOR, 400);
    expect(entries[0]?.firstSavedAt).toBe(3);
  });

  it("範囲内に保存の無い作品は取得しない", async () => {
    expect(await listTimelineSketchesByOwner(db, AUTHOR, 400)).toEqual([]);
  });
});

/**
 * 本人の限定公開の作品 (#426)。ほかの一覧と逆向きで、出るのは限定公開だけ。
 * 本人にしか返さないページ (`/@<login>/unlisted`) が使う。
 */
describe("本人の限定公開の作品", () => {
  const UNLISTED = "Unlisted00000000";
  /** 限定公開で凍結した作品。本人が辿れるよう、印を付けて出す。 */
  const UNLISTED_FROZEN = "UnlistedFrozen00";
  /** 外れる種: 限定公開だが未保存・tombstone、それに他人の限定公開。 */
  const UNLISTED_UNSAVED = "UnlistedUnsaved0";
  const UNLISTED_DELETED = "UnlistedDeleted0";
  const OTHERS_UNLISTED = "OthersUnlisted00";

  beforeEach(() => {
    insert({ id: UNLISTED_FROZEN, visibility: "unlisted", frozen: true });
    insert({ id: UNLISTED_UNSAVED, visibility: "unlisted", revision: null });
    insert({ id: UNLISTED_DELETED, visibility: "unlisted", deleted: true });
    insert({ id: OTHERS_UNLISTED, visibility: "unlisted", owner: OTHER });
  });

  const ids = async (d: D1Database, owner = AUTHOR) =>
    (await listUnlistedSketchesByOwner(d, owner, 50)).items
      .map((item) => item.id)
      .sort();

  it("出るのは本人の、保存済みの限定公開の作品だけ (凍結した作品も出る)", async () => {
    expect(await ids(db)).toEqual([UNLISTED, UNLISTED_FROZEN].sort());
    expect(await countUnlistedSketchesByOwner(db, AUTHOR)).toBe(2);
  });

  it("公開の作品は出ない (公開の一覧とは重ならない)", async () => {
    expect(await ids(db)).not.toContain(LISTED);
  });

  it("他人の限定公開の作品は出ない", async () => {
    expect(await ids(db, OTHER)).toEqual([OTHERS_UNLISTED]);
    expect(await ids(db)).not.toContain(OTHERS_UNLISTED);
  });

  it("条件は断片から取っている (外すと本人の作品がすべて出る)", async () => {
    const all = [
      ...SEED_IDS,
      UNLISTED_FROZEN,
      UNLISTED_UNSAVED,
      UNLISTED_DELETED,
    ].sort();
    expect(await ids(leaky)).toEqual(all);
    expect(await countUnlistedSketchesByOwner(leaky, AUTHOR)).toBe(all.length);
  });

  it("ページ送りは新しい順で、続きのカーソルを返す", async () => {
    sqlite
      .prepare("UPDATE sketches SET updated_at = 10 WHERE id = ?")
      .run(UNLISTED_FROZEN);
    const first = await listUnlistedSketchesByOwner(db, AUTHOR, 1);
    expect(first.items.map((item) => item.id)).toEqual([UNLISTED_FROZEN]);
    expect(first.next).not.toBeNull();

    const second = await listUnlistedSketchesByOwner(db, AUTHOR, 1, first.next);
    expect(second.items.map((item) => item.id)).toEqual([UNLISTED]);
    expect(second.next).toBeNull();
  });
});
