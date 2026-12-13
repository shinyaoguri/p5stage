/**
 * スタジオの所属者のライブ中の作品 (#534)。
 *
 * スタジオのページの「いま書いています」の元。ここは**所属者のライブ中の公開作品**を
 * ライブの新しい順に引くだけで、そのうちスタジオに関わる作品 (出した作品・雛形から派生した
 * 作品) に絞るのはページ側 (`lib/studios/live.ts`) — 見る人に見えるコレクションで絞るため。
 *
 * ライブの条件はトップの棚 (`listLiveSketches`) と同じ断片を使う (公開・書き出し済み・
 * 凍結していない・消していない・一覧から外していない)。Node 同梱の SQLite (`node:sqlite`) に
 * 実際のマイグレーションを全部当てて確かめる (`studios-hosts-store.test.ts` と同じやり方)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { listMemberLiveSketches } from "../src/lib/studios/store";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite.prepare(sql).all(...args),
        meta: { changes: 0 },
      }),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const STUDIO = "studio-live-0001";
const OTHER_STUDIO = "studio-live-0002";
const HOST = 1;
const MEMBER = 2;
const OUTSIDER = 3;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  for (const [id, owner] of [
    [STUDIO, HOST],
    [OTHER_STUDIO, OUTSIDER],
  ] as const) {
    sqlite.exec(
      `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       VALUES ('${id}', ${owner}, 't', '', 'token-${id}', 0, 0)`
    );
  }
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${MEMBER}, 'member', 2),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 1)`
  );
});

/** 作品を置く。既定はライブ中の公開作品。 */
function sketch(
  id: string,
  owner: number,
  options: {
    liveSince?: number | null;
    studioLiveSince?: number | null;
    studioLiveAuto?: boolean;
    visibility?: "public" | "unlisted";
    revision?: string | null;
    frozen?: boolean;
    deleted?: boolean;
    forkedFrom?: string | null;
    listingHold?: "template" | "unchanged_fork" | null;
  } = {}
): void {
  const {
    liveSince = 1000,
    studioLiveSince = null,
    studioLiveAuto = false,
    visibility = "public",
    revision = "rev",
    frozen = false,
    deleted = false,
    forkedFrom = null,
    listingHold = null,
  } = options;
  const sql = (value: string | number | null) =>
    value === null ? "NULL" : typeof value === "number" ? value : `'${value}'`;
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision,
                           forked_from_sketch_id, live_since, studio_live_since,
                           gist_deleted_at, deleted_at, listing_hold, created_at, updated_at)
     VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', '${visibility}', ${sql(revision)},
             ${sql(forkedFrom)}, ${sql(liveSince)}, ${sql(studioLiveSince)},
             ${frozen ? 1 : "NULL"},
             ${deleted ? 1 : "NULL"}, ${sql(listingHold)}, 0, 0)`
  );
  // 種は区切り済み (作品の顔がある — #679) として入れる。
  sqlite.exec(
    "UPDATE sketches SET published_revision = current_revision WHERE published_revision IS NULL"
  );
  if (studioLiveAuto) {
    sqlite.exec(`UPDATE sketches SET studio_live_auto = 1 WHERE id = '${id}'`);
  }
}

const ids = async (limit = 10) =>
  (await listMemberLiveSketches(db, STUDIO, limit)).map((s) => s.id);

describe("listMemberLiveSketches", () => {
  it("所属者 (主催もメンバーも) のライブ中の公開作品を、ライブの新しい順に返す", async () => {
    sketch("host-live", HOST, { liveSince: 1000 });
    sketch("member-live", MEMBER, { liveSince: 2000 });
    const found = await listMemberLiveSketches(db, STUDIO, 10);
    expect(found.map((s) => s.id)).toEqual(["member-live", "host-live"]);
    // カードに要る作者と系譜の値も持って返す。
    expect(found[0]?.ownerLogin).toBe("member");
  });

  it("所属していない人の作品は返さない (別のスタジオの所属者も)", async () => {
    sketch("outsider-live", OUTSIDER);
    expect(await ids()).toEqual([]);
  });

  it("ライブでない・限定公開・書き出し前・凍結・削除・雛形のままの作品は返さない", async () => {
    sketch("not-live", MEMBER, { liveSince: null });
    sketch("unlisted", MEMBER, { visibility: "unlisted" });
    sketch("unsaved", MEMBER, { revision: null });
    sketch("frozen", MEMBER, { frozen: true });
    sketch("deleted", MEMBER, { deleted: true });
    // 雛形のまま・派生元から変えていない作品は一覧に載らない (ADR 0084)。トップの棚と同じ。
    sketch("template-only", MEMBER, { listingHold: "template" });
    sketch("unchanged-fork", MEMBER, { listingHold: "unchanged_fork" });
    expect(await ids()).toEqual([]);
  });

  it("件数の上限で切る (新しい方を残す)", async () => {
    for (const n of [1, 2, 3]) {
      sketch(`live-${n}`, MEMBER, { liveSince: n * 1000 });
    }
    expect(await ids(2)).toEqual(["live-3", "live-2"]);
  });

  it("派生元を持って返す (雛形からの派生で絞るため)", async () => {
    sketch("template", HOST, { liveSince: null });
    sketch("derived", MEMBER, { forkedFrom: "template" });
    const [derived] = await listMemberLiveSketches(db, STUDIO, 10);
    expect(derived?.forkedFromSketchId).toBe("template");
  });

  it("スタジオの所属者にだけ見せるライブ中の限定公開の作品も、ライブの新しい順に混ぜて返す (#858)", async () => {
    sketch("public-live", HOST, { liveSince: 1000 });
    sketch("studio-live", MEMBER, {
      visibility: "unlisted",
      liveSince: null,
      studioLiveSince: 2000,
    });
    sketch("older-studio-live", HOST, {
      visibility: "unlisted",
      liveSince: null,
      studioLiveSince: 500,
    });
    expect(await ids()).toEqual([
      "studio-live",
      "public-live",
      "older-studio-live",
    ]);
  });

  it("スタジオのライブの旗が立っていても、公開・書き出し前・凍結・削除・雛形のままの作品は返さない (#858)", async () => {
    const studio = { liveSince: null, studioLiveSince: 1000 } as const;
    // 公開作品のスタジオの旗は、立っていても外へのライブの条件で見る (旗が残っただけの行)。
    sketch("public-flag", MEMBER, { ...studio, visibility: "public" });
    sketch("unsaved", MEMBER, {
      ...studio,
      visibility: "unlisted",
      revision: null,
    });
    sketch("frozen", MEMBER, {
      ...studio,
      visibility: "unlisted",
      frozen: true,
    });
    sketch("deleted", MEMBER, {
      ...studio,
      visibility: "unlisted",
      deleted: true,
    });
    sketch("template-only", MEMBER, {
      ...studio,
      visibility: "unlisted",
      listingHold: "template",
    });
    sketch("outsider", OUTSIDER, { ...studio, visibility: "unlisted" });
    expect(await ids()).toEqual([]);
  });

  it("自動の回 (#859) は公開作品でもスタジオの旗で返す。公開のライブも立っていれば 1 度だけ", async () => {
    sketch("auto-public", MEMBER, {
      liveSince: null,
      studioLiveSince: 2000,
      studioLiveAuto: true,
    });
    sketch("auto-unlisted", HOST, {
      visibility: "unlisted",
      liveSince: null,
      studioLiveSince: 1500,
      studioLiveAuto: true,
    });
    // 両方の旗が立った行 (本来は立たない) は、公開のライブとして 1 度だけ並ぶ。
    sketch("both", HOST, {
      liveSince: 1000,
      studioLiveSince: 3000,
      studioLiveAuto: true,
    });
    const found = await listMemberLiveSketches(db, STUDIO, 10);
    expect(found.map((s) => s.id)).toEqual([
      "auto-public",
      "auto-unlisted",
      "both",
    ]);
    expect(found[0]?.studioLiveAuto).toBe(true);
  });
});
