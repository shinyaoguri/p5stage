/**
 * メンバーの作品の Gist のまとめての取得 (#446 / ADR 0087) の読み書き。
 *
 * **Gist の ID を主催に渡す唯一の経路** なので、セキュリティの境界をここで縛る。
 *
 * - 設定がオフのスタジオでは、主催にも一覧 (Gist の ID) を返さない
 * - 主催 (共同主催を含む) だけが引け、メンバー・非所属者・未所属の ID は「無い」と同じ
 * - 入るのは、設定がオンの間にメンバーが出した作品だけ (ピック・オフの間に出したもの・
 *   削除した作品・凍結した作品は入らない)
 *
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  countGistCloneEntries,
  deleteStudio,
  listGistCloneTargets,
  listSubmitTargets,
  loadStudioPage,
  updateStudioGistClone,
  upsertEntry,
} from "../src/lib/studios/store";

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
  const allNow = (sql: string, args: SQLInputValue[]) => ({
    results: sqlite
      .prepare(sql)
      .all(...args)
      .map((row) => ({ ...row })),
  });
  const runNow = (sql: string, args: SQLInputValue[]) => {
    // RETURNING 付きの書き込みは行を返す (D1 の first() と同じ)。
    const info = sqlite.prepare(sql).run(...args);
    return { results: [] as never[], meta: { changes: Number(info.changes) } };
  };
  const isRead = (sql: string) => /^\s*SELECT/i.test(sql);
  const statement = (sql: string, args: SQLInputValue[]): FakeStatement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    run: () => Promise.resolve(runNow(sql, args)),
    all: () => Promise.resolve(allNow(sql, args)),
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
        const results = statements.map((item) =>
          isRead(item.sql)
            ? allNow(item.sql, item.args)
            : runNow(item.sql, item.args)
        );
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

const STUDIO = "studio-gistcl01";
const OTHER_STUDIO = "studio-gistcl02";
const COLLECTION = "collection-gc001";
const SECOND = "collection-gc002";
const OWNER = 1;
const CO_HOST = 2;
const MEMBER_A = 3;
const MEMBER_B = 4;
const OUTSIDER = 5;
const A_WORK = "SketchGistCloneA1";
const A_SECOND = "SketchGistCloneA2";
const B_WORK = "SketchGistCloneB1";
const HOST_PICK = "SketchGistCloneH1";
const NOW = 1_800_000_000_000;

/** 作品 ID から Gist ID を決める (16 進だけ)。 */
function gistOf(sketchId: string): string {
  const hex = [...sketchId]
    .map((char) => char.charCodeAt(0).toString(16))
    .join("");
  return hex.slice(-32).padStart(32, "0");
}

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
       (${OWNER}, 'owner', NULL, 0, 0),
       (${CO_HOST}, 'co-host', NULL, 0, 0),
       (${MEMBER_A}, 'member-a', NULL, 0, 0),
       (${MEMBER_B}, 'member-b', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at)
     VALUES ('${STUDIO}', ${OWNER}, '授業', '', 'token-1', 'unlisted', 0, 0),
            ('${OTHER_STUDIO}', ${OUTSIDER}, '別', '', 'token-2', 'members', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${OWNER}, 'host', 1),
       ('${STUDIO}', ${CO_HOST}, 'host', 2),
       ('${STUDIO}', ${MEMBER_A}, 'member', 3),
       ('${STUDIO}', ${MEMBER_B}, 'member', 4),
       ('${OTHER_STUDIO}', ${OUTSIDER}, 'host', 5)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '第 1 回', '', 0, NULL, 0, 0, 0),
            ('${SECOND}', '${STUDIO}', '第 2 回', '', 1, NULL, 0, 0, 0)`
  );
  for (const [id, owner] of [
    [A_WORK, MEMBER_A],
    [A_SECOND, MEMBER_A],
    [B_WORK, MEMBER_B],
    [HOST_PICK, OWNER],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${owner}, '${gistOf(id)}', '${id}', 'unlisted', 'rev', 0, 0)`
    );
  }
});

/** 出す。既定は、出す画面が告知を見せた (設定がオンなら見せているはず) とする。 */
async function add(
  sketchId: string,
  addedBy: number,
  kind: "entry" | "pick",
  collectionId = COLLECTION,
  gistCloneNotice = true
): Promise<boolean> {
  return upsertEntry(
    db,
    {
      collectionId,
      sketchId,
      addedBy,
      revision: "rev",
      kind,
      hideCode: false,
      gistCloneNotice,
    },
    NOW
  );
}

async function setGistClone(actor: number, enabled: boolean): Promise<boolean> {
  return updateStudioGistClone(db, STUDIO, actor, enabled, NOW);
}

/** 一覧に入った作品 ID。一覧が引けなければその種類。 */
async function listed(actor: number): Promise<string[] | string> {
  const listing = await listGistCloneTargets(db, STUDIO, actor, "local");
  if (listing.kind !== "ok") return listing.kind;
  return listing.targets.map((target) => target.sketchId).sort();
}

describe("設定 (updateStudioGistClone)", () => {
  it("既定ではオフ", async () => {
    const page = await loadStudioPage(db, STUDIO, OWNER);
    expect(page?.studio.gistClone).toBe(false);
  });

  it("作成者も共同主催も切り替えられる", async () => {
    expect(await setGistClone(OWNER, true)).toBe(true);
    expect((await loadStudioPage(db, STUDIO, OWNER))?.studio.gistClone).toBe(
      true
    );
    expect(await setGistClone(CO_HOST, false)).toBe(true);
    expect((await loadStudioPage(db, STUDIO, OWNER))?.studio.gistClone).toBe(
      false
    );
  });

  it("メンバー・非所属者は切り替えられない", async () => {
    expect(await setGistClone(MEMBER_A, true)).toBe(false);
    expect(await setGistClone(OUTSIDER, true)).toBe(false);
    expect((await loadStudioPage(db, STUDIO, OWNER))?.studio.gistClone).toBe(
      false
    );
  });

  it("出し先の候補に設定が載る (出す欄で告知するため)", async () => {
    await setGistClone(OWNER, true);
    const rows = await listSubmitTargets(db, MEMBER_A, null);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.studioGistClone)).toBe(true);
  });
});

describe("一覧を引ける人 (listGistCloneTargets)", () => {
  beforeEach(async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
  });

  it("作成者と共同主催は引ける", async () => {
    expect(await listed(OWNER)).toEqual([A_WORK]);
    expect(await listed(CO_HOST)).toEqual([A_WORK]);
  });

  it("メンバー (出した本人も)・非所属者は「無い」と同じ", async () => {
    expect(await listed(MEMBER_A)).toBe("not_found");
    expect(await listed(MEMBER_B)).toBe("not_found");
    expect(await listed(OUTSIDER)).toBe("not_found");
  });

  it("共同主催から外すと引けなくなる", async () => {
    sqlite.exec(
      `UPDATE studio_members SET role = 'member' WHERE user_id = ${CO_HOST}`
    );
    expect(await listed(CO_HOST)).toBe("not_found");
  });

  it("削除したスタジオは主催にも「無い」", async () => {
    expect(await deleteStudio(db, STUDIO, OWNER, NOW)).toBe(true);
    expect(await listed(OWNER)).toBe("not_found");
  });

  it("別のスタジオの主催は引けない", async () => {
    expect(
      (await listGistCloneTargets(db, OTHER_STUDIO, OWNER, "local")).kind
    ).toBe("not_found");
  });
});

describe("設定がオフのスタジオ", () => {
  it("主催にも一覧を返さず、Gist の ID を渡さない", async () => {
    await add(A_WORK, MEMBER_A, "entry");
    const listing = await listGistCloneTargets(db, STUDIO, OWNER, "local");
    expect(listing).toEqual({ kind: "disabled" });
    expect(JSON.stringify(listing)).not.toContain(gistOf(A_WORK));
  });

  it("オンの間に出された作品も、オフにすれば返さない", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    await setGistClone(OWNER, false);
    expect(await listed(OWNER)).toBe("disabled");
    // オンに戻せば、オンの間に出された作品がまた対象になる。
    await setGistClone(OWNER, true);
    expect(await listed(OWNER)).toEqual([A_WORK]);
  });
});

describe("一覧に入る作品", () => {
  it("オンにする前に出された作品は入らない", async () => {
    await add(A_WORK, MEMBER_A, "entry");
    await setGistClone(OWNER, true);
    await add(B_WORK, MEMBER_B, "entry");
    expect(await listed(OWNER)).toEqual([B_WORK]);
    expect(await countGistCloneEntries(db, STUDIO)).toEqual({
      included: 1,
      excluded: 1,
      pending: 0,
    });
  });

  it("オンの間に出し直せば入る。オフの間に出し直せば外れる", async () => {
    await add(A_WORK, MEMBER_A, "entry");
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    expect(await listed(OWNER)).toEqual([A_WORK]);

    await setGistClone(OWNER, false);
    await add(A_WORK, MEMBER_A, "entry");
    await setGistClone(OWNER, true);
    expect(await listed(OWNER)).toEqual([]);
  });

  it("告知を見せていない画面から出した作品は、設定がオンでも入らない", async () => {
    await setGistClone(OWNER, true);
    // 画面を開いた後に主催がオンにした (告知は出ていない) 場合。
    await add(A_WORK, MEMBER_A, "entry", COLLECTION, false);
    await add(B_WORK, MEMBER_B, "entry", COLLECTION, true);
    expect(await listed(OWNER)).toEqual([B_WORK]);
  });

  it("凍結した作品は、オフの間に出された件数にも数えない", async () => {
    await add(A_WORK, MEMBER_A, "entry");
    await add(B_WORK, MEMBER_B, "entry");
    sqlite.exec(
      `UPDATE sketches SET gist_deleted_at = 1 WHERE id = '${B_WORK}'`
    );
    await setGistClone(OWNER, true);
    expect(await countGistCloneEntries(db, STUDIO)).toEqual({
      included: 0,
      excluded: 1,
      pending: 0,
    });
  });

  it("主催のピックは入らない (作者は告知を見ていない)", async () => {
    await setGistClone(OWNER, true);
    // 主催がメンバーの作品をピックとして置いても入らない。
    await add(B_WORK, OWNER, "pick");
    await add(HOST_PICK, OWNER, "pick");
    await add(A_WORK, MEMBER_A, "entry");
    expect(await listed(OWNER)).toEqual([A_WORK]);
  });

  it("ピックに gist_clone = 1 は表の CHECK でも書けない", () => {
    sqlite.exec(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('${COLLECTION}', '${HOST_PICK}', ${OWNER}, 0, 'rev', 'pick')`
    );
    expect(() =>
      sqlite.exec(
        `UPDATE studio_entries SET gist_clone = 1 WHERE sketch_id = '${HOST_PICK}'`
      )
    ).toThrow(/CHECK/);
  });

  it("削除した作品と、Gist が消えて凍結した作品は入らない", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    await add(A_SECOND, MEMBER_A, "entry");
    await add(B_WORK, MEMBER_B, "entry");
    sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = '${A_WORK}'`);
    sqlite.exec(
      `UPDATE sketches SET gist_deleted_at = 1 WHERE id = '${A_SECOND}'`
    );
    expect(await listed(OWNER)).toEqual([B_WORK]);
  });

  it("主催者にも別環境や出所不明の Gist を渡さない", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    await add(B_WORK, MEMBER_B, "entry");
    sqlite
      .prepare("UPDATE sketches SET gist_environment='beta' WHERE id=?")
      .run(A_WORK);
    expect(await listGistCloneTargets(db, STUDIO, OWNER, "dev")).toMatchObject({
      kind: "ok",
      targets: [],
    });
    expect(await listGistCloneTargets(db, STUDIO, OWNER, "beta")).toMatchObject(
      { kind: "ok", targets: [{ sketchId: A_WORK }] }
    );
    expect(
      await listGistCloneTargets(db, STUDIO, OWNER, "production")
    ).toMatchObject({ kind: "ok", targets: [{ sketchId: B_WORK }] });
  });

  it("コレクションと作者・Gist ID を添え、コレクションは並び順で全部返す", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry", SECOND);
    const listing = await listGistCloneTargets(db, STUDIO, CO_HOST, "local");
    expect(listing.kind).toBe("ok");
    if (listing.kind !== "ok") return;
    expect(listing.studioTitle).toBe("授業");
    expect(listing.collections.map((item) => item.id)).toEqual([
      COLLECTION,
      SECOND,
    ]);
    expect(listing.targets).toEqual([
      {
        collectionId: SECOND,
        collectionTitle: "第 2 回",
        collectionPosition: 1,
        userId: MEMBER_A,
        login: "member-a",
        sketchId: A_WORK,
        sketchTitle: A_WORK,
        gistId: gistOf(A_WORK),
        addedAt: NOW,
        pending: false,
      },
    ]);
  });
});

describe("出した版がまだ作者の Gist に届いていない作品 (#1015)", () => {
  /** A の作品を Gist へ後から送る作品にし、`revision` を控えに積む。 */
  function addPending(revision: string): void {
    sqlite.exec(
      `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
       VALUES ('${gistOf(A_WORK)}', ${MEMBER_A}, 'base', 0)`
    );
    sqlite.exec(
      `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
       VALUES ('${gistOf(A_WORK)}', '${revision}', 'base', 'member-a', 0, '{"files":{},"kept":{}}')`
    );
  }

  async function pendingOf(actor: number): Promise<Record<string, boolean>> {
    const listing = await listGistCloneTargets(db, STUDIO, actor, "local");
    if (listing.kind !== "ok") throw new Error(listing.kind);
    return Object.fromEntries(
      listing.targets.map((target) => [target.sketchId, target.pending])
    );
  }

  it("出した版が控えにあれば印が立ち、件数に数える", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    await add(B_WORK, MEMBER_B, "entry");
    addPending("rev");
    expect(await pendingOf(OWNER)).toEqual({ [A_WORK]: true, [B_WORK]: false });
    expect(await countGistCloneEntries(db, STUDIO)).toEqual({
      included: 2,
      excluded: 0,
      pending: 1,
    });
  });

  it("控えにあるのが出した版と別の版なら立てない (出した版は届いている)", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    addPending("newer");
    expect(await pendingOf(OWNER)).toEqual({ [A_WORK]: false });
    expect((await countGistCloneEntries(db, STUDIO)).pending).toBe(0);
  });

  it("外部編集の上へ付け直された版は、付け直した後の版が届くまで印が立つ (#1183)", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    addPending("rebased2");
    sqlite.exec(
      `INSERT INTO gist_revision_aliases (gist_id, revision, replaced_by) VALUES
         ('${gistOf(A_WORK)}', 'rev', 'rebased1'),
         ('${gistOf(A_WORK)}', 'rebased1', 'rebased2')`
    );
    expect(await pendingOf(OWNER)).toEqual({ [A_WORK]: true });
    expect((await countGistCloneEntries(db, STUDIO)).pending).toBe(1);
    sqlite.exec(`DELETE FROM gist_outbox WHERE revision = 'rebased2'`);
    expect(await pendingOf(OWNER)).toEqual({ [A_WORK]: false });
    expect((await countGistCloneEntries(db, STUDIO)).pending).toBe(0);
  });

  it("届いて控えから消えれば印は消える", async () => {
    await setGistClone(OWNER, true);
    await add(A_WORK, MEMBER_A, "entry");
    addPending("rev");
    sqlite.exec(`DELETE FROM gist_outbox WHERE revision = 'rev'`);
    expect(await pendingOf(OWNER)).toEqual({ [A_WORK]: false });
    expect((await countGistCloneEntries(db, STUDIO)).pending).toBe(0);
  });

  it("対象にならない作品 (オフの間に出した) は件数に数えない", async () => {
    await add(A_WORK, MEMBER_A, "entry");
    addPending("rev");
    await setGistClone(OWNER, true);
    expect(await countGistCloneEntries(db, STUDIO)).toEqual({
      included: 0,
      excluded: 1,
      pending: 0,
    });
  });
});
