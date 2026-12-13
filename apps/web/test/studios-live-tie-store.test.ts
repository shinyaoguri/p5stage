/**
 * スタジオの中に限ったライブ (#858 / ADR 0131) の、結び付きの判定と旗の突き合わせ。
 *
 * 結び付き (ADR 0090 決定 2 の線) は、作者と見る人が同じスタジオに所属していて、作品が
 * 見る人に見えるコレクションに出されているか、その雛形から直に派生したもの。旗
 * (`studio_live_since`) は、ライブを選んでいて限定公開で結び付いているときだけ立つ。
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる
 * (`studios-live-store.test.ts` と同じやり方)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { syncLiveSince } from "../src/lib/live/presence-store";
import { isStudioTiedFor } from "../src/lib/studios/live-tie";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite.prepare(sql).all(...args),
        meta: { changes: 0 },
      }),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    run: () => {
      const result = sqlite.prepare(sql).run(...args);
      return Promise.resolve({ meta: { changes: Number(result.changes) } });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const STUDIO = "studio-tie-0001";
const HOST = 1;
const AUTHOR = 2;
const MEMBER = 3;
const OUTSIDER = 4;
const COLLECTION = "collection-1";
const NOW = 1_700_000_000_000;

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
       (${AUTHOR}, 'author', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1),
       ('${STUDIO}', ${AUTHOR}, 'member', 2),
       ('${STUDIO}', ${MEMBER}, 'member', 3)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections (id, studio_id, title, position, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', 'c', 0, 0, 0)`
  );
});

const sql = (value: string | number | null) =>
  value === null ? "NULL" : typeof value === "number" ? value : `'${value}'`;

/** 作者の作品を置く。既定は書き出し済みの限定公開。 */
function sketch(
  id: string,
  options: {
    visibility?: "public" | "unlisted";
    forkedFrom?: string | null;
    studioLiveSince?: number | null;
    owner?: number;
  } = {}
): void {
  const {
    visibility = "unlisted",
    forkedFrom = null,
    studioLiveSince = null,
    owner = AUTHOR,
  } = options;
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision,
                           forked_from_sketch_id, studio_live_since, created_at, updated_at)
     VALUES ('${id}', ${owner}, 'gist-${id}', '${id}', '${visibility}', 'rev',
             ${sql(forkedFrom)}, ${sql(studioLiveSince)}, 0, 0)`
  );
}

/** 作品をコレクションに出す。 */
function enter(
  sketchId: string,
  options: { kind?: "entry" | "pick"; addedBy?: number } = {}
): void {
  const { kind = "entry", addedBy = AUTHOR } = options;
  sqlite.exec(
    `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
     VALUES ('${COLLECTION}', '${sketchId}', ${addedBy}, 0, 'rev', '${kind}')`
  );
}

const subject = (id: string, forkedFromSketchId: string | null = null) => ({
  id,
  ownerId: AUTHOR,
  visibility: "unlisted" as const,
  forkedFromSketchId,
});

describe("isStudioTiedFor", () => {
  it("コレクションに出した作品は、同じスタジオの所属者 (主催・メンバー・作者本人) に結び付く", async () => {
    sketch("s");
    enter("s");
    for (const viewer of [HOST, MEMBER, AUTHOR]) {
      expect(await isStudioTiedFor(db, subject("s"), viewer)).toBe(true);
    }
  });

  it("所属していない人には結び付かない", async () => {
    sketch("s");
    enter("s");
    expect(await isStudioTiedFor(db, subject("s"), OUTSIDER)).toBe(false);
  });

  it("出しておらず雛形からの派生でもない作品は結び付かない", async () => {
    sketch("s");
    expect(await isStudioTiedFor(db, subject("s"), MEMBER)).toBe(false);
  });

  it("コレクションの雛形から直に派生した作品は、出す前でも結び付く", async () => {
    sketch("template", { owner: HOST });
    sqlite.exec(
      `UPDATE studio_collections SET template_sketch_id = 'template' WHERE id = '${COLLECTION}'`
    );
    sketch("derived", { forkedFrom: "template" });
    expect(
      await isStudioTiedFor(db, subject("derived", "template"), MEMBER)
    ).toBe(true);
  });

  it("準備中のコレクションは主催にだけ結び付く", async () => {
    sketch("s");
    enter("s");
    sqlite.exec(`UPDATE studio_collections SET draft = 1`);
    expect(await isStudioTiedFor(db, subject("s"), MEMBER)).toBe(false);
    expect(await isStudioTiedFor(db, subject("s"), HOST)).toBe(true);
  });

  it("主催だけのコレクションに出した作品は、主催と出した本人にだけ結び付く", async () => {
    sketch("s");
    enter("s");
    sqlite.exec(`UPDATE studio_collections SET hosts_only = 1`);
    expect(await isStudioTiedFor(db, subject("s"), MEMBER)).toBe(false);
    expect(await isStudioTiedFor(db, subject("s"), HOST)).toBe(true);
    expect(await isStudioTiedFor(db, subject("s"), AUTHOR)).toBe(true);
  });

  it("作者がスタジオを外れたら結び付きは切れる", async () => {
    sketch("s");
    enter("s");
    sqlite.exec(
      `DELETE FROM studio_members WHERE studio_id = '${STUDIO}' AND user_id = ${AUTHOR}`
    );
    expect(await isStudioTiedFor(db, subject("s"), MEMBER)).toBe(false);
  });

  it("削除したスタジオでは結び付かない", async () => {
    sketch("s");
    enter("s");
    sqlite.exec(`UPDATE studios SET deleted_at = 1`);
    expect(await isStudioTiedFor(db, subject("s"), MEMBER)).toBe(false);
  });
});

describe("syncLiveSince のスタジオの旗 (#858)", () => {
  const flag = () =>
    sqlite
      .prepare(
        "SELECT live_since, studio_live_since FROM sketches WHERE id = 's'"
      )
      .get() as { live_since: number | null; studio_live_since: number | null };

  it("スタジオ向けのライブを選んだ限定公開の結び付いた作品に立て、公開の旗は立てない", async () => {
    sketch("s");
    enter("s");
    const state = await syncLiveSince(db, "s", false, NOW, true);
    expect(state).toMatchObject({ live: false, studioLive: true });
    expect(flag()).toEqual({ live_since: null, studio_live_since: NOW });
  });

  it("結び付いていなければ立てない", async () => {
    sketch("s");
    const state = await syncLiveSince(db, "s", false, NOW, true);
    expect(state.studioLive).toBe(false);
    expect(flag().studio_live_since).toBeNull();
  });

  it("公開作品にはスタジオの旗を立てない (スタジオ向けの選択が残っていても外へのライブにもしない)", async () => {
    sketch("s", { visibility: "public" });
    enter("s");
    const state = await syncLiveSince(db, "s", false, NOW, true);
    expect(state).toMatchObject({ live: false, studioLive: false });
    expect(flag()).toEqual({ live_since: null, studio_live_since: null });
  });

  it("外へのライブの選択では、限定公開の作品に旗を立てない", async () => {
    sketch("s");
    enter("s");
    const state = await syncLiveSince(db, "s", true, NOW, false);
    expect(state).toMatchObject({ live: false, studioLive: false });
    expect(flag()).toEqual({ live_since: null, studio_live_since: null });
  });

  it("選択が無くなったら下ろす", async () => {
    sketch("s", { studioLiveSince: NOW - 1 });
    enter("s");
    const state = await syncLiveSince(db, "s", false, NOW, false);
    expect(state.studioLive).toBe(false);
    expect(flag().studio_live_since).toBeNull();
  });

  it("ライブ中に作者がスタジオを外れたら、次の突き合わせで下ろす", async () => {
    sketch("s", { studioLiveSince: NOW - 1 });
    enter("s");
    sqlite.exec(
      `DELETE FROM studio_members WHERE studio_id = '${STUDIO}' AND user_id = ${AUTHOR}`
    );
    const state = await syncLiveSince(db, "s", false, NOW, true);
    expect(state.studioLive).toBe(false);
    expect(flag().studio_live_since).toBeNull();
  });

  it("立っている間の起床では書き直さない", async () => {
    sketch("s", { studioLiveSince: NOW - 1 });
    enter("s");
    const state = await syncLiveSince(db, "s", false, NOW, true);
    expect(state.studioLive).toBe(true);
    expect(flag().studio_live_since).toBe(NOW - 1);
  });
});
