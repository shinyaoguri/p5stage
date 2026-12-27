/**
 * 次の回のための複製の書き込み (#272)。
 *
 * 写すのは設定 (見える範囲・参加の仕方・既定のライセンス) とコレクション、主催のピック
 * (#1430) だけで、メンバーの作品・メンバー・招待の鍵・受付の終了は持ち越さない。主催でなければ何も作らない。
 * どれも SQL の中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際の
 * マイグレーションを全部当てて確かめる。D1 の `batch()` は 1 つのトランザクションで
 * 当てる (どれかが落ちれば全部巻き戻る) ので、ここでもそう真似る。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { WEEK_MS } from "../src/lib/studios/duplicate";
import { duplicateStudio } from "../src/lib/studios/store";

interface FakeStatement {
  readonly sql: string;
  readonly args: SQLInputValue[];
  bind(...next: SQLInputValue[]): FakeStatement;
  run(): Promise<{ results: never[]; meta: { changes: number } }>;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  first(): Promise<Record<string, unknown> | null>;
}

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const runNow = (sql: string, args: SQLInputValue[]) => {
    const info = sqlite.prepare(sql).run(...args);
    return { results: [] as never[], meta: { changes: Number(info.changes) } };
  };
  const statement = (sql: string, args: SQLInputValue[]): FakeStatement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    run: () => Promise.resolve(runNow(sql, args)),
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => ({ ...row })),
      }),
    first: () => {
      const row = sqlite.prepare(sql).get(...args);
      return Promise.resolve(row === undefined ? null : { ...row });
    },
  });

  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: FakeStatement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((item) => runNow(item.sql, item.args));
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        return Promise.reject(error);
      }
    },
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const SOURCE = "source-studio-01";
const HOST = 1;
const CO_HOST = 2;
const MEMBER = 3;
const OUTSIDER = 4;
const CREATED = Date.UTC(2027, 3, 1, 9, 0);
const DEADLINE = Date.UTC(2027, 3, 16, 14, 59);
const NOW = CREATED + 26 * WEEK_MS + 2 * 24 * 60 * 60 * 1000;
const INPUT = { title: "後期の入門", description: "2027 後期" };

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // D1 は外部キーを既定で確かめる。
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0),
       (${CO_HOST}, 'co-host', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  // 元のスタジオは外に開いていて、受付を閉じてある。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, archived_at,
                          visibility, join_policy, created_at, updated_at)
     VALUES ('${SOURCE}', ${HOST}, '前期の入門', '2027 前期', 'old-token', ${CREATED + 20 * WEEK_MS},
             'unlisted', 'open', ${CREATED}, ${CREATED})`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${SOURCE}', ${HOST}, 'host', ${CREATED}),
       ('${SOURCE}', ${CO_HOST}, 'host', ${CREATED}),
       ('${SOURCE}', ${MEMBER}, 'member', ${CREATED})`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES
       ('col-b', '${SOURCE}', '第 2 回', '', 5, NULL, 1, ${CREATED}, ${CREATED}),
       ('col-a', '${SOURCE}', '第 1 回', 'circle()', 2, ${DEADLINE}, 0, ${CREATED}, ${CREATED})`
  );
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
     VALUES ('Sketch0000000001', ${MEMBER}, 'g1', 'w', 'unlisted', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
     VALUES ('col-a', 'Sketch0000000001', ${MEMBER}, ${CREATED}, 'rev', 'entry')`
  );
});

function rows(
  sql: string,
  ...args: SQLInputValue[]
): Record<string, unknown>[] {
  return sqlite
    .prepare(sql)
    .all(...args)
    .map((row) => ({ ...row }));
}

function studioCount(): number {
  return Number(rows("SELECT COUNT(*) AS n FROM studios")[0]?.n);
}

describe("duplicateStudio", () => {
  it("Gist のまとめての取得の設定は引き継がない (#446)", async () => {
    sqlite.exec(`UPDATE studios SET gist_clone = 1 WHERE id = '${SOURCE}'`);
    const created = await duplicateStudio(db, SOURCE, HOST, INPUT, NOW);
    const id = created?.studio.id ?? "";
    expect(created?.studio.gistClone).toBe(false);
    expect(rows("SELECT gist_clone FROM studios WHERE id = ?", id)).toEqual([
      { gist_clone: 0 },
    ]);
  });

  it("主催は、設定とコレクションをコピーした新しいスタジオを作れる", async () => {
    const created = await duplicateStudio(db, SOURCE, HOST, INPUT, NOW);
    expect(created).not.toBeNull();
    const id = created?.studio.id ?? "";
    expect(id).not.toBe(SOURCE);

    expect(
      rows(
        `SELECT owner_id, title, description, archived_at, visibility, join_policy,
                created_at
           FROM studios WHERE id = ?`,
        id
      )
    ).toEqual([
      {
        owner_id: HOST,
        title: "後期の入門",
        description: "2027 後期",
        archived_at: null,
        visibility: "unlisted",
        join_policy: "open",
        created_at: NOW,
      },
    ]);
    expect(created?.studio).toMatchObject({
      visibility: "unlisted",
      joinPolicy: "open",
      archivedAt: null,
    });

    // 締切は 26 週ずれ、並びは詰め直され、準備中は準備中のまま。
    expect(
      rows(
        `SELECT title, description, position, deadline_at, draft
           FROM studio_collections WHERE studio_id = ? ORDER BY position`,
        id
      )
    ).toEqual([
      {
        title: "第 1 回",
        description: "circle()",
        position: 0,
        deadline_at: DEADLINE + 26 * WEEK_MS,
        draft: 0,
      },
      {
        title: "第 2 回",
        description: "",
        position: 1,
        deadline_at: null,
        draft: 1,
      },
    ]);
  });

  it("メンバーの作品・メンバー・招待の鍵は持ち越さない。複製した人だけが主催になる", async () => {
    const created = await duplicateStudio(db, SOURCE, CO_HOST, INPUT, NOW);
    const id = created?.studio.id ?? "";

    expect(
      rows("SELECT user_id, role FROM studio_members WHERE studio_id = ?", id)
    ).toEqual([{ user_id: CO_HOST, role: "host" }]);
    expect(
      rows("SELECT owner_id FROM studios WHERE id = ?", id)[0]?.owner_id
    ).toBe(CO_HOST);
    expect(
      rows(
        `SELECT COUNT(*) AS n FROM studio_entries e
           JOIN studio_collections c ON c.id = e.collection_id
          WHERE c.studio_id = ?`,
        id
      )[0]?.n
    ).toBe(0);
    const token = rows("SELECT invite_token FROM studios WHERE id = ?", id)[0]
      ?.invite_token;
    expect(token).not.toBe("old-token");
    expect(created?.inviteToken).toBe(token);
  });

  describe("主催が並べた教材 (#1430 / ADR 1430)", () => {
    const picks = (id: string) =>
      rows(
        `SELECT c.title, e.sketch_id AS sketch, e.kind, e.added_by AS by,
                e.added_revision AS revision, e.exposed, e.hide_code AS hidden,
                e.award, e.gist_clone AS clone, e.position
           FROM studio_entries e JOIN studio_collections c ON c.id = e.collection_id
          WHERE c.studio_id = ?
          ORDER BY c.position, e.position IS NULL, e.position,
                   e.kind = 'pick' DESC, e.added_at, e.sketch_id`,
        id
      );
    /** 主催のピックを置く。`Pick…` の番号の大きいものほど先に置いた並びにする。 */
    const pick = (
      sketch: string,
      at: number,
      values: {
        collection?: string;
        hidden?: number;
        exposed?: number;
        position?: number | null;
        owner?: number;
      } = {}
    ) =>
      sqlite.exec(
        `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
           VALUES ('${sketch}', ${values.owner ?? HOST}, 'g-${sketch}', 'p', 'unlisted', 'now-${sketch}', 0, 0);
         INSERT INTO studio_entries
             (collection_id, sketch_id, added_by, added_at, added_revision, kind, hide_code, exposed, position)
           VALUES ('${values.collection ?? "col-a"}', '${sketch}', ${HOST}, ${at}, 'old', 'pick',
                   ${values.hidden ?? 0}, ${values.exposed ?? 1}, ${values.position ?? "NULL"})`
      );

    it("回ごとに、並び順とコードを隠す設定を付けて写す。提出は写さない", async () => {
      pick("Pick000000000009", CREATED);
      pick("Pick000000000005", CREATED + 1, { hidden: 1 });
      pick("Pick000000000001", CREATED + 2, { owner: MEMBER });
      pick("Pick000000000003", CREATED, { collection: "col-b" });
      const created = await duplicateStudio(db, SOURCE, CO_HOST, INPUT, NOW);

      const copied = {
        kind: "pick",
        by: CO_HOST,
        exposed: 1,
        hidden: 0,
        award: null,
        clone: 0,
        position: null,
      };
      expect(picks(created?.studio.id ?? "")).toEqual(
        (
          [
            ["第 1 回", "Pick000000000009", 0],
            ["第 1 回", "Pick000000000005", 1],
            ["第 1 回", "Pick000000000001", 0],
            ["第 2 回", "Pick000000000003", 0],
          ] as const
        ).map(([title, sketch, hidden]) => ({
          ...copied,
          title,
          sketch,
          hidden,
          // 置き直したときと同じく、今の版を指す。
          revision: `now-${sketch}`,
        }))
      );
    });

    it("主催が並べ替えた順も写す", async () => {
      pick("Pick000000000001", CREATED, { position: 2 });
      pick("Pick000000000002", CREATED + 1, { position: 0 });
      sqlite.exec(
        "UPDATE studio_entries SET play_seconds = 40, mapping_id = 'tower', fit = 'cover' WHERE sketch_id = 'Pick000000000001'"
      );
      const created = await duplicateStudio(db, SOURCE, HOST, INPUT, NOW);
      const id = created?.studio.id ?? "";
      expect(picks(id).map(({ sketch }) => sketch)).toEqual([
        "Pick000000000002",
        "Pick000000000001",
      ]);
      // 作品ごとの長さ (#1435) と映し方 (#1439) も写す。
      expect(
        rows(
          `SELECT e.play_seconds AS seconds, e.mapping_id AS mapping, e.fit FROM studio_entries e
             JOIN studio_collections c ON c.id = e.collection_id
            WHERE c.studio_id = ? ORDER BY e.position`,
          id
        )
      ).toEqual([
        { seconds: null, mapping: null, fit: null },
        { seconds: 40, mapping: "tower", fit: "cover" },
      ]);
    });

    it("削除した作品は写さず、外に出していなかった限定公開の作品は出さないまま写す", async () => {
      pick("Pick000000000001", CREATED);
      pick("Pick000000000002", CREATED + 1, { exposed: 0 });
      sqlite.exec(
        "UPDATE sketches SET deleted_at = 1 WHERE id = 'Pick000000000001'"
      );
      const created = await duplicateStudio(db, SOURCE, HOST, INPUT, NOW);
      expect(picks(created?.studio.id ?? "")).toMatchObject([
        { sketch: "Pick000000000002", exposed: 0 },
      ]);
    });
  });

  it("元のスタジオには触らない", async () => {
    await duplicateStudio(db, SOURCE, HOST, INPUT, NOW);
    expect(
      rows("SELECT title, archived_at FROM studios WHERE id = ?", SOURCE)
    ).toEqual([{ title: "前期の入門", archived_at: CREATED + 20 * WEEK_MS }]);
    expect(
      rows(
        "SELECT COUNT(*) AS n FROM studio_collections WHERE studio_id = ?",
        SOURCE
      )[0]?.n
    ).toBe(2);
  });

  it("メンバーと非所属者は複製できず、何も作らない", async () => {
    expect(await duplicateStudio(db, SOURCE, MEMBER, INPUT, NOW)).toBeNull();
    expect(await duplicateStudio(db, SOURCE, OUTSIDER, INPUT, NOW)).toBeNull();
    expect(
      await duplicateStudio(db, "missing-studio-0", HOST, INPUT, NOW)
    ).toBeNull();
    expect(studioCount()).toBe(1);
  });
});
