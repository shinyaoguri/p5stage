/**
 * 編集の回の表 (#447 の段 1 / ADR 0156 決定 4)。
 *
 * 回は区切りのたびに `sketches` のトリガーが 1 行書く (migration 0065)。トリガーと既存の作品の
 * まとめ方 (「これまでの版」) は SQL の中にあるので、`edit-seal.test.ts` と同じく Node 同梱の
 * SQLite に実際のマイグレーションを当て、区切りの各経路から確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { completeSync } from "../src/lib/sketches/gist-outbox";
import { recordRevision } from "../src/lib/sketches/revision-log";
import { sealEdit, sealIdleEdits } from "../src/lib/sketches/seal";
import { SEAL_ASSIGNMENTS } from "../src/lib/sketches/seal-sql";
import {
  createSketchFromGist,
  deleteSketch,
  setCurrentRevision,
} from "../src/lib/sketches/store";

import { asD1 } from "./helpers/sqlite-d1";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

function migrationNames(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort();
}

const OWNER = 7;
const ID = "SSSSSSSSSSSSSSSS";
const OTHER = "OOOOOOOOOOOOOOOO";
const GIST = "gist-session";
const EDITED = { fingerprint: "edited", template: false } as const;
const MINUTE = 60_000;
const REV1 = "1".repeat(40);
const REV2 = "2".repeat(40);
const REV3 = "3".repeat(40);
const REV4 = "4".repeat(40);

let sqlite: DatabaseSync;
let db: D1Database;

function migrate(names: readonly string[]): void {
  for (const name of names) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
}

async function create(id: string, gistId: string): Promise<void> {
  await createSketchFromGist(
    db,
    OWNER,
    { title: "t", description: "", visibility: "public" },
    gistId,
    true,
    0,
    null,
    id
  );
}

/** エディタの保存と同じ順で、台帳へ載せてから配信の版を進める (区切らない)。 */
async function save(
  id: string,
  gistId: string,
  revision: string,
  at: number
): Promise<void> {
  await recordRevision(db, gistId, revision, [], at);
  await setCurrentRevision(db, id, revision, null, at, EDITED);
}

interface SessionRow {
  seq: number;
  revision: string;
  sealed_after: number | null;
  sealed_through: number | null;
  first_revision_at: number | null;
  legacy: number;
}

/** 作品の回を古い順に (`node:sqlite` の行は null プロトタイプなので素のオブジェクトへ)。 */
function sessions(id = ID): SessionRow[] {
  return sqlite
    .prepare(
      `SELECT seq, revision, sealed_after, sealed_through, first_revision_at, legacy
         FROM sketch_edit_sessions WHERE sketch_id = ? ORDER BY seq`
    )
    .all(id)
    .map((row) => ({ ...row }) as unknown as SessionRow);
}

function session(
  seq: number,
  revision: string,
  sealedAfter: number | null,
  sealedThrough: number | null,
  firstRevisionAt: number | null,
  legacy = 0
): SessionRow {
  return {
    seq,
    revision,
    sealed_after: sealedAfter,
    sealed_through: sealedThrough,
    first_revision_at: firstRevisionAt,
    legacy,
  };
}

describe("区切りで回を 1 行書く", () => {
  beforeEach(async () => {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    migrate(migrationNames());
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${String(OWNER)}, 'owner', NULL, 0, 0)`
    );
    await create(ID, GIST);
  });

  it("区切るたびに回が増え、境は前の回の境から区切った版の台帳の時刻まで", async () => {
    await save(ID, GIST, REV1, 1_000);
    await save(ID, GIST, REV2, 2_000);
    await sealEdit(db, ID, 9_000);
    await save(ID, GIST, REV3, 10_000);
    await save(ID, GIST, REV4, 11_000);
    await sealEdit(db, ID, 20_000);

    expect(sessions()).toEqual([
      session(1, REV2, null, 2_000, 1_000),
      session(2, REV4, 2_000, 11_000, 10_000),
    ]);
  });

  it("区切る版が無い区切り (冪等の空振り) と、一度も保存していない作品では書かない", async () => {
    expect(await sealEdit(db, ID, 1_000)).toBeNull();
    expect(sessions()).toEqual([]);

    await save(ID, GIST, REV1, 2_000);
    await sealEdit(db, ID, 3_000);
    expect(await sealEdit(db, ID, 4_000)).toBeNull();
    expect(sessions()).toHaveLength(1);
  });

  it("同じ版で顔を書き直しても回は増えない (サンプルの種の流し直し)", async () => {
    await save(ID, GIST, REV1, 1_000);
    await sealEdit(db, ID, 2_000);
    // `scripts/samples/plan.ts` は流すたびに条件なしで区切りの式を当てる。
    sqlite.exec(`UPDATE sketches SET ${SEAL_ASSIGNMENTS} WHERE id = '${ID}'`);
    expect(sessions()).toHaveLength(1);
  });

  it("区切る前の保存は回を書かない (編集の回の途中)", async () => {
    await save(ID, GIST, REV1, 1_000);
    await save(ID, GIST, REV2, 2_000);
    expect(sessions()).toEqual([]);
  });

  it("30 分保存が無いときの区切り (日次の網) も、作品ごとに 1 回書く", async () => {
    await create(OTHER, "gist-other");
    await save(ID, GIST, REV1, 1 * MINUTE);
    await save(OTHER, "gist-other", REV2, 2 * MINUTE);

    await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10);

    expect(sessions(ID)).toEqual([session(1, REV1, null, MINUTE, MINUTE)]);
    expect(sessions(OTHER)).toEqual([
      session(1, REV2, null, 2 * MINUTE, 2 * MINUTE),
    ]);
  });

  it("エディタの外で版を進めてその場で区切る経路 (取り込み・再検証) も 1 回になる", async () => {
    await recordRevision(db, GIST, REV1, [], 1_000);
    await setCurrentRevision(db, ID, REV1, null, 1_000, EDITED, {
      seal: true,
    });

    expect(sessions()).toEqual([session(1, REV1, null, 1_000, 1_000)]);
  });

  it("届いたら区切る予約の間は書かず、届いて区切ったときに予約の版で書く。後の保存は次の回", async () => {
    await save(ID, GIST, REV1, 1_000);
    sqlite
      .prepare(
        `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
         VALUES (?, ?, ?, 0)`
      )
      .run(GIST, OWNER, REV1);
    await sealEdit(db, ID, 1_500);
    /** 保存の経路と同じく、台帳と配信の版を進めて控えに積む (まだ Gist に無い)。 */
    const savePending = async (
      revision: string,
      parent: string,
      at: number
    ) => {
      await save(ID, GIST, revision, at);
      sqlite
        .prepare(
          `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
           VALUES (?, ?, ?, 'owner', ?, '{"files":{},"kept":{}}')`
        )
        .run(GIST, revision, parent, at);
    };

    await savePending(REV2, REV1, 2_000);
    expect(await sealEdit(db, ID, 3_000)).toMatchObject({ kind: "deferred" });
    expect(sessions()).toHaveLength(1);
    await savePending(REV3, REV2, 4_000);

    await completeSync(db, GIST, REV1, [REV2], 5_000);

    expect(sessions()).toEqual([
      session(1, REV1, null, 1_000, 1_000),
      // 区切ったのは予約の REV2。届くまでに書いた REV3 (4_000) は境の外 = 次の回。
      session(2, REV2, 1_000, 2_000, 2_000),
    ]);
  });

  it("作品を消すと回も消え、tombstone は回を書かない", async () => {
    await create(OTHER, "gist-other");
    await save(ID, GIST, REV1, 1_000);
    await sealEdit(db, ID, 2_000);
    await save(OTHER, "gist-other", REV2, 1_000);
    await sealEdit(db, OTHER, 2_000);

    expect(await deleteSketch(db, ID, OWNER, 3_000)).toBe(GIST);

    expect(sessions(ID)).toEqual([]);
    expect(sessions(OTHER)).toHaveLength(1);
  });
});

describe("migration 0065 (既存の作品は「これまでの版」の 1 回)", () => {
  /** 0065 の手前まで当てた DB に、状態の違う作品を置いてから 0065 以降を当てる。 */
  function migrateAround(seed: string): void {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    const names = migrationNames();
    const at = names.findIndex((name) => name.startsWith("0065_"));
    expect(at).toBeGreaterThan(0);
    migrate(names.slice(0, at));
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${String(OWNER)}, 'owner', NULL, 0, 0);
       ${seed}`
    );
    migrate(names.slice(at));
  }

  it("区切った版までを 1 回にまとめ、顔の無い作品には回を作らない。回の途中の版は次の区切りで 2 回目", async () => {
    migrateAround(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at,
                             updated_at, current_revision, published_revision,
                             sealed_through)
       VALUES ('${ID}', ${String(OWNER)}, 'g1', 't', 'public', 0, 0,
               '${REV3}', '${REV2}', 200),
              ('editing', ${String(OWNER)}, 'g2', 't', 'public', 0, 0,
               '${REV1}', NULL, NULL),
              ('empty', ${String(OWNER)}, NULL, 't', 'public', 0, 0,
               NULL, NULL, NULL);
       INSERT INTO gist_revisions (gist_id, revision, created_at)
       VALUES ('g1', '${REV1}', 100), ('g1', '${REV2}', 200),
              ('g1', '${REV3}', 300), ('g2', '${REV1}', 100);`
    );

    expect(sessions(ID)).toEqual([session(1, REV2, null, 200, 100, 1)]);
    expect(sessions("editing")).toEqual([]);
    expect(sessions("empty")).toEqual([]);

    // 移行の時点で回の途中だった REV3 は、次の区切りで 2 回目になる。
    await sealEdit(db, ID, 1_000);
    expect(sessions(ID)).toEqual([
      session(1, REV2, null, 200, 100, 1),
      session(2, REV3, 200, 300, 300),
    ]);
  });

  it("台帳が片付いた作品も、境と顔の版だけで回を作る", () => {
    migrateAround(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at,
                             updated_at, current_revision, published_revision,
                             sealed_through)
       VALUES ('${ID}', ${String(OWNER)}, 'g1', 't', 'public', 0, 0,
               '${REV1}', '${REV1}', 100);`
    );

    expect(sessions(ID)).toEqual([session(1, REV1, null, 100, null, 1)]);
  });
});
