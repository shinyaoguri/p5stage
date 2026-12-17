/**
 * プロフィールの見出しに置く作品 (#493 / ADR 0073 決定 4)。
 *
 * 約束 (2026-12-11 の #493 の決定):
 *
 * - 選べるのは本人の、誰でも開ける公開作品だけ。他人の作品・限定公開・凍結・運営の処分・
 *   まだ顔の無い作品・無い ID は選べない
 * - 選んだ後に限定公開・凍結・運営の処分になったら見出しに出さないが、**選んだことは残し**、
 *   公開に戻れば元どおり出る
 * - 雛形のまま (`listing_hold`) の作品も、作者が選んだのなら出す
 * - 作品を消したら、選んだことも消す (`deleteSketch`)
 *
 * SQL の中にある性質なので、Node 同梱の SQLite に実際のマイグレーションをすべて当てて確かめる。
 */

import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { deleteSketch } from "../src/lib/sketches/store";
import {
  getHeadlineChoice,
  getProfileHeadline,
  HEADLINE_CANDIDATE_LIMIT,
  HeadlineInputError,
  listHeadlineCandidates,
  parseHeadlineBody,
  setProfileHeadline,
} from "../src/lib/users/headline";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const AUTHOR = 1;
const OTHER = 2;

const WORK = "HeadlineWork0001";
const SECOND = "HeadlineWork0002";
const OTHERS_WORK = "OthersWork000001";
const MISSING = "MissingWork00001";

let sqlite: DatabaseSync;
let db: D1Database;

interface Seed {
  readonly id: string;
  readonly owner?: number;
  readonly updatedAt?: number;
}

function insertUser(id: number, login: string): void {
  sqlite
    .prepare(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (?, ?, NULL, 0, 0)`
    )
    .run(id, login);
}

/** 区切り済みの公開作品 (作品の顔がある — #679) を入れる。 */
function insertSketch({ id, owner = AUTHOR, updatedAt = 0 }: Seed): void {
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, published_revision)
       VALUES (?, ?, ?, ?, 'public', 0, ?, 'rev1', 'rev1')`
    )
    .run(id, owner, `gist-${id}`, `作品 ${id}`, updatedAt);
}

function update(id: string, assignment: string): void {
  sqlite.prepare(`UPDATE sketches SET ${assignment} WHERE id = ?`).run(id);
}

function storedChoice(userId: number): unknown {
  return sqlite
    .prepare(`SELECT headline_sketch_id AS id FROM users WHERE id = ?`)
    .get(userId)?.id;
}

beforeEach(() => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  insertUser(AUTHOR, "author");
  insertUser(OTHER, "other");
  insertSketch({ id: WORK, updatedAt: 10 });
  insertSketch({ id: SECOND, updatedAt: 20 });
  insertSketch({ id: OTHERS_WORK, owner: OTHER });
});

describe("parseHeadlineBody", () => {
  it("作品 ID の形の文字列と null (置かない) を通す", () => {
    expect(parseHeadlineBody({ sketchId: WORK })).toBe(WORK);
    expect(parseHeadlineBody({ sketchId: null })).toBeNull();
  });

  it("形の違う ID・空文字・ID 以外の型は断る", () => {
    for (const sketchId of [
      "",
      "short",
      `${WORK}x`,
      "Headline/Work001",
      42,
      true,
      {},
    ]) {
      expect(() => parseHeadlineBody({ sketchId })).toThrow(HeadlineInputError);
    }
  });

  it("オブジェクトでない本文と、sketchId の無い本文は断る", () => {
    for (const body of [null, "x", [WORK], {}, { id: WORK }]) {
      expect(() => parseHeadlineBody(body)).toThrow(HeadlineInputError);
    }
  });
});

describe("見出しの作品を選ぶ", () => {
  it("本人の公開作品を選ぶと、見出しに出る", async () => {
    expect(await getProfileHeadline(db, AUTHOR)).toBeNull();

    expect(await setProfileHeadline(db, AUTHOR, WORK)).toBe(true);

    const headline = await getProfileHeadline(db, AUTHOR);
    expect(headline?.id).toBe(WORK);
    expect(headline?.ownerLogin).toBe("author");
    expect(await getHeadlineChoice(db, AUTHOR)).toEqual({
      sketchId: WORK,
      shown: true,
    });
  });

  it("選び直すと差し替わり、null で外せる", async () => {
    await setProfileHeadline(db, AUTHOR, WORK);
    await setProfileHeadline(db, AUTHOR, SECOND);
    expect((await getProfileHeadline(db, AUTHOR))?.id).toBe(SECOND);

    expect(await setProfileHeadline(db, AUTHOR, null)).toBe(true);
    expect(await getProfileHeadline(db, AUTHOR)).toBeNull();
    expect(await getHeadlineChoice(db, AUTHOR)).toEqual({
      sketchId: null,
      shown: false,
    });
  });

  it("他人の作品・無い ID は選べず、いまの選択も変えない", async () => {
    await setProfileHeadline(db, AUTHOR, WORK);

    expect(await setProfileHeadline(db, AUTHOR, OTHERS_WORK)).toBe(false);
    expect(await setProfileHeadline(db, AUTHOR, MISSING)).toBe(false);

    expect(storedChoice(AUTHOR)).toBe(WORK);
  });

  it.each([
    ["限定公開", "visibility = 'unlisted'"],
    ["凍結", "gist_deleted_at = 1"],
    ["通報で仮に外している", "moderation_hold = 'pending'"],
    ["運営が外した", "moderation_hold = 'hidden'"],
    ["顔がまだ無い (最初の編集の回の途中)", "published_revision = NULL"],
  ])("%s の作品は選べない", async (_label, assignment) => {
    update(WORK, assignment);

    expect(await setProfileHeadline(db, AUTHOR, WORK)).toBe(false);
    expect(storedChoice(AUTHOR)).toBeNull();
  });

  it("ライブ中なら顔がまだ無くても選べる (作品ページで作者の最新が出る)", async () => {
    update(WORK, "published_revision = NULL, live_since = 1");

    expect(await setProfileHeadline(db, AUTHOR, WORK)).toBe(true);
    expect((await getProfileHeadline(db, AUTHOR))?.id).toBe(WORK);
  });

  it("雛形のまま (listing_hold) の作品も、選べて出る", async () => {
    update(
      WORK,
      "listing_hold = 'template', published_listing_hold = 'template'"
    );

    expect(await setProfileHeadline(db, AUTHOR, WORK)).toBe(true);
    expect((await getProfileHeadline(db, AUTHOR))?.id).toBe(WORK);
  });
});

describe("選んだ後に出せなくなった作品", () => {
  it.each([
    ["限定公開", "visibility = 'unlisted'", "visibility = 'public'"],
    ["凍結", "gist_deleted_at = 1", "gist_deleted_at = NULL"],
    ["運営の処分", "moderation_hold = 'hidden'", "moderation_hold = NULL"],
  ])(
    "%s になったら出さないが、選んだことは残り、戻せばまた出る",
    async (_label, hide, restore) => {
      await setProfileHeadline(db, AUTHOR, WORK);

      update(WORK, hide);
      expect(await getProfileHeadline(db, AUTHOR)).toBeNull();
      expect(await getHeadlineChoice(db, AUTHOR)).toEqual({
        sketchId: WORK,
        shown: false,
      });

      update(WORK, restore);
      expect((await getProfileHeadline(db, AUTHOR))?.id).toBe(WORK);
    }
  );

  it("作品を消したら、選んだことも消える", async () => {
    await setProfileHeadline(db, AUTHOR, WORK);

    expect(await deleteSketch(db, WORK, AUTHOR, 100)).toBe(`gist-${WORK}`);

    expect(storedChoice(AUTHOR)).toBeNull();
    expect(await getHeadlineChoice(db, AUTHOR)).toEqual({
      sketchId: null,
      shown: false,
    });
  });

  it("ほかの作品を消しても、選んだことは残る", async () => {
    await setProfileHeadline(db, AUTHOR, WORK);

    await deleteSketch(db, SECOND, AUTHOR, 100);

    expect(storedChoice(AUTHOR)).toBe(WORK);
  });

  it("他人の作品を指していても (書き換えられた行)、見出しには出さない", async () => {
    sqlite
      .prepare(`UPDATE users SET headline_sketch_id = ? WHERE id = ?`)
      .run(OTHERS_WORK, AUTHOR);

    expect(await getProfileHeadline(db, AUTHOR)).toBeNull();
    expect((await getHeadlineChoice(db, AUTHOR)).shown).toBe(false);
  });
});

describe("listHeadlineCandidates", () => {
  it("本人の、誰でも開ける公開作品だけを新しい順に並べる", async () => {
    insertSketch({ id: "Unlisted00000001", updatedAt: 30 });
    update("Unlisted00000001", "visibility = 'unlisted'");
    insertSketch({ id: "Frozen0000000001", updatedAt: 40 });
    update("Frozen0000000001", "gist_deleted_at = 1");

    expect(await listHeadlineCandidates(db, AUTHOR)).toEqual([
      { id: SECOND, title: `作品 ${SECOND}` },
      { id: WORK, title: `作品 ${WORK}` },
    ]);
  });

  it(`候補は ${String(HEADLINE_CANDIDATE_LIMIT)} 件までに切る`, async () => {
    for (let i = 0; i < HEADLINE_CANDIDATE_LIMIT; i += 1) {
      insertSketch({
        id: `Many${String(i).padStart(12, "0")}`,
        updatedAt: 100 + i,
      });
    }

    const candidates = await listHeadlineCandidates(db, AUTHOR);
    expect(candidates).toHaveLength(HEADLINE_CANDIDATE_LIMIT);
    // 新しい方から切るので、古い種 (WORK) は落ちる。
    expect(candidates.map((c) => c.id)).not.toContain(WORK);
  });
});
