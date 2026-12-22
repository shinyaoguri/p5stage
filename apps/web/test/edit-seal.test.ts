/**
 * 編集の回の区切り (#679 / ADR 0108 決定 1) の D1 側。
 *
 * 区切り (`sealEdit` など) は 1 文の UPDATE で、作品の顔 (`published_*`) と見せてよい版の
 * 境 (`sealed_through`) を書く。台帳の絞り込み・サムネイルの書き込み・一覧の条件・
 * 既存の作品の埋め戻し (migration 0046) も SQL の中にある性質なので、Node 同梱の SQLite
 * (`node:sqlite`) に実際のマイグレーションを当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  listRevisions,
  recordRevision,
} from "../src/lib/sketches/revision-log";
import { completeSync, stopSync } from "../src/lib/sketches/gist-outbox";
import {
  sealEdit,
  sealEditIfIdle,
  sealIdleEdits,
} from "../src/lib/sketches/seal";
import {
  countListing,
  createSketchFromGist,
  getSketch,
  setCurrentRevision,
  setMotionThumbnail,
  setThumbnailRevision,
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
const GIST = "gist-seal";
const EDITED = { fingerprint: "edited", template: false } as const;
const MINUTE = 60_000;
/** 版の SHA (動くサムネイルの鍵は SHA の形でないと読めない)。 */
const REV1 = "1".repeat(40);
const REV2 = "2".repeat(40);

/** 区切った結果。`unsyncedBy` は、顔にした版がまだ Gist に無いときの作者。 */
const sealedAt = (revision: string, unsyncedBy: number | null = null) =>
  ({ revision, unsyncedBy }) as const;

let sqlite: DatabaseSync;
let db: D1Database;

function migrate(names: readonly string[]): void {
  for (const name of names) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
}

/** 作品を作る (作った時点では中身が無い)。 */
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

async function sketch(id = ID) {
  const found = await getSketch(db, id);
  if (found === null) throw new Error("作品が無い");
  return found;
}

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

describe("sealEdit", () => {
  it("作者の最新を作品の顔にし、その版が台帳へ載った時刻までを見せてよい境にする", async () => {
    await save(ID, GIST, REV1, 1_000);
    await save(ID, GIST, REV2, 2_000);
    expect((await sketch()).publishedRevision).toBeNull();

    expect(await sealEdit(db, ID, 9_000)).toEqual(sealedAt(REV2));

    const sealed = await sketch();
    expect(sealed.publishedRevision).toBe(REV2);
    // 時計 (9_000) ではなく、区切った版が台帳に載った時刻。
    expect(sealed.sealedThrough).toBe(2_000);
    // 区切りで一覧の並びを進める (エディタの保存は進めない)。
    expect(sealed.updatedAt).toBe(9_000);
  });

  it("区切る版が無ければ何も書かない (冪等)", async () => {
    await save(ID, GIST, REV1, 1_000);
    expect(await sealEdit(db, ID, 2_000)).toEqual(sealedAt(REV1));
    expect(await sealEdit(db, ID, 3_000)).toBeNull();
    expect((await sketch()).updatedAt).toBe(2_000);
  });

  it("一度も保存していない作品は区切らない", async () => {
    expect(await sealEdit(db, ID, 1_000)).toBeNull();
    expect((await sketch()).publishedRevision).toBeNull();
  });

  it("touch しなければ一覧の並びを動かさない (取り込み・派生・再検証)", async () => {
    await save(ID, GIST, REV1, 1_000);
    await sealEdit(db, ID, 5_000, { touch: false });
    const sealed = await sketch();
    expect(sealed.publishedRevision).toBe(REV1);
    expect(sealed.updatedAt).toBe(0);
  });

  it("作者の最新のサムネイルを、顔のサムネイルに写す", async () => {
    await save(ID, GIST, REV1, 1_000);
    await setThumbnailRevision(db, ID, OWNER, REV1, null);
    await setMotionThumbnail(db, ID, OWNER, {
      revision: REV1,
      mime: "video/webm",
    });
    expect((await sketch()).publishedThumbnailRevision).toBeNull();

    await sealEdit(db, ID, 2_000);
    const sealed = await sketch();
    expect(sealed.publishedThumbnailRevision).toBe(REV1);
    expect(sealed.publishedMotionThumbnail?.revision).toBe(REV1);
  });
});

describe("サムネイルの書き込み (顔の 1 枚)", () => {
  it("編集の回の途中の版のサムネイルは、顔の 1 枚を動かさない", async () => {
    await save(ID, GIST, REV1, 1_000);
    await setThumbnailRevision(db, ID, OWNER, REV1, null);
    await sealEdit(db, ID, 2_000);

    await save(ID, GIST, REV2, 3_000);
    await setThumbnailRevision(db, ID, OWNER, REV2, null);
    const editing = await sketch();
    expect(editing.thumbnailRevision).toBe(REV2);
    expect(editing.publishedThumbnailRevision).toBe(REV1);
  });

  it("区切りの後に着地した顔の版のサムネイルは、顔の 1 枚も進める", async () => {
    await save(ID, GIST, REV1, 1_000);
    // 撮影が区切りに追いつかなかった。
    await sealEdit(db, ID, 2_000);
    await setThumbnailRevision(db, ID, OWNER, REV1, null);
    await setMotionThumbnail(db, ID, OWNER, {
      revision: REV1,
      mime: "video/webm",
    });
    const sealed = await sketch();
    expect(sealed.publishedThumbnailRevision).toBe(REV1);
    expect(sealed.publishedMotionThumbnail?.revision).toBe(REV1);
  });
});

describe("30 分保存が無いときの区切り", () => {
  it("sealEditIfIdle: 最後の保存が境より新しければ区切らず、古ければ区切る", async () => {
    await save(ID, GIST, REV1, 10 * MINUTE);
    await save(ID, GIST, REV2, 20 * MINUTE);

    // 境 (今 - 30 分) が最後の保存より前。まだ編集中。
    expect(await sealEditIfIdle(db, ID, 20 * MINUTE - 1, 50 * MINUTE)).toBe(
      null
    );
    // 境ちょうど (最後の保存が境と同じ時刻) は区切る。
    expect(await sealEditIfIdle(db, ID, 20 * MINUTE, 50 * MINUTE)).toEqual(
      sealedAt(REV2)
    );
    expect((await sketch()).sealedThrough).toBe(20 * MINUTE);
  });

  it("sealIdleEdits: 保存の止まった作品だけを、上限の数まで区切る", async () => {
    await create(OTHER, "gist-other");
    await save(ID, GIST, REV1, 10 * MINUTE);
    await save(OTHER, "gist-other", "o1", 40 * MINUTE);

    const result = await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10);
    expect(result).toEqual([{ id: ID, ...sealedAt(REV1) }]);
    expect((await sketch(OTHER)).publishedRevision).toBeNull();

    // 区切った作品はもう区切らない。
    expect(await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10)).toEqual([]);
  });

  it("sealIdleEdits: 上限で切る", async () => {
    await create(OTHER, "gist-other");
    await save(ID, GIST, REV1, 1 * MINUTE);
    await save(OTHER, "gist-other", "o1", 2 * MINUTE);
    for (let round = 0; round < 2; round += 1) {
      const sealed = await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 1);
      expect(sealed).toHaveLength(1);
    }
  });
});

describe("Gist へ後から送る作品 (#1173): 区切りは Gist への同期を待たない", () => {
  const REV3 = "3".repeat(40);

  /** 同期を始める (届いた先端は REV1)。 */
  async function startSync(): Promise<void> {
    await save(ID, GIST, REV1, 1_000);
    sqlite
      .prepare(
        `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
         VALUES (?, ?, ?, 0)`
      )
      .run(GIST, OWNER, REV1);
  }

  /** 保存の経路と同じく、台帳と配信の版を進めて控えに積む (まだ Gist に無い)。 */
  async function savePending(
    revision: string,
    parent: string,
    at: number
  ): Promise<void> {
    await save(ID, GIST, revision, at);
    sqlite
      .prepare(
        `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
         VALUES (?, ?, ?, 'owner', ?, '{"files":{},"kept":{}}')`
      )
      .run(GIST, revision, parent, at);
  }

  /** 前の版のコードが残した「届いたら区切る」予約 (#1017)。 */
  const reserve = (revision: string) =>
    sqlite
      .prepare("UPDATE gist_sync_state SET seal_revision = ? WHERE gist_id = ?")
      .run(revision, GIST);
  const reserved = () =>
    (
      sqlite
        .prepare("SELECT seal_revision FROM gist_sync_state WHERE gist_id = ?")
        .get(GIST) as { seal_revision: string | null }
    ).seal_revision;
  const urgent = (revision: string) =>
    (
      sqlite
        .prepare(
          "SELECT urgent FROM gist_outbox WHERE gist_id = ? AND revision = ?"
        )
        .get(GIST, revision) as { urgent: number } | undefined
    )?.urgent;

  it("作者の最新がもう Gist にあれば区切るだけで、送り手は起こさない", async () => {
    await startSync();
    expect(await sealEdit(db, ID, 2_000)).toEqual(sealedAt(REV1));
  });

  it("作者の最新がまだ控えにあっても、その版で区切って急ぎにする", async () => {
    await startSync();
    await sealEdit(db, ID, 1_500);
    await savePending(REV2, REV1, 2_000);

    expect(await sealEdit(db, ID, 3_000)).toEqual(sealedAt(REV2, OWNER));
    const face = await sketch();
    expect(face.publishedRevision).toBe(REV2);
    // 時計ではなく、区切った版が台帳に載った時刻。
    expect(face.sealedThrough).toBe(2_000);
    expect(face.updatedAt).toBe(3_000);
    expect(urgent(REV2)).toBe(1);
  });

  it("同期を止めた Gist でも区切る", async () => {
    await startSync();
    await savePending(REV2, REV1, 2_000);
    await stopSync(db, GIST, "diverged", null, 2_500);

    await sealEdit(db, ID, 3_000);
    expect((await sketch()).publishedRevision).toBe(REV2);
  });

  it("区切った後に書いた版は、次の区切りまで伏せる", async () => {
    await startSync();
    await savePending(REV2, REV1, 2_000);
    await sealEdit(db, ID, 3_000);
    await savePending(REV3, REV2, 4_000);

    const face = await sketch();
    expect(face.publishedRevision).toBe(REV2);
    expect(face.currentRevision).toBe(REV3);
    expect(face.sealedThrough).toBe(2_000);
    expect(urgent(REV3)).toBe(0);
  });

  it("遅れて届いた古い版は、先へ進んだ顔を戻さない", async () => {
    await startSync();
    await savePending(REV2, REV1, 2_000);
    // 前の版のコードが REV2 を予約したまま、作者が続けて書いて区切った。
    reserve(REV2);
    await savePending(REV3, REV2, 4_000);
    expect(await sealEdit(db, ID, 5_000)).toEqual(sealedAt(REV3, OWNER));
    expect(reserved()).toBeNull();
    const before = await sketch();

    await completeSync(db, GIST, REV1, [REV2], 6_000);
    await completeSync(db, GIST, REV2, [REV3], 7_000);

    expect(await sketch()).toEqual(before);
  });

  it("前の版のコードが残した予約は、届いても区切らない (次の区切りが最新の版で区切る)", async () => {
    await startSync();
    await sealEdit(db, ID, 1_500);
    await savePending(REV2, REV1, 10 * MINUTE);
    reserve(REV2);

    await completeSync(db, GIST, REV1, [REV2], 11 * MINUTE);
    expect((await sketch()).publishedRevision).toBe(REV1);

    const sealed = await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10);
    expect(sealed).toEqual([{ id: ID, ...sealedAt(REV2) }]);
    expect(reserved()).toBeNull();
  });

  it("sealEditIfIdle: 30 分保存が無ければ、控えにある版でも区切る", async () => {
    await startSync();
    await savePending(REV2, REV1, 10 * MINUTE);

    expect(await sealEditIfIdle(db, ID, 10 * MINUTE - 1, 50 * MINUTE)).toBe(
      null
    );
    expect((await sketch()).publishedRevision).toBeNull();
    expect(await sealEditIfIdle(db, ID, 20 * MINUTE, 50 * MINUTE)).toEqual(
      sealedAt(REV2, OWNER)
    );
    expect(await sealEditIfIdle(db, ID, 20 * MINUTE, 51 * MINUTE)).toBeNull();
  });

  it("sealIdleEdits: 控えにある版でも区切って急ぎにし、作者を返す", async () => {
    await startSync();
    await savePending(REV2, REV1, 10 * MINUTE);

    expect(await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10)).toEqual([
      { id: ID, ...sealedAt(REV2, OWNER) },
    ]);
    expect(urgent(REV2)).toBe(1);
    expect(await sealIdleEdits(db, 30 * MINUTE, 60 * MINUTE, 10)).toEqual([]);
  });

  it("限定公開の作品は、区切っても限定公開のままで一覧に載らない", async () => {
    await startSync();
    sqlite
      .prepare("UPDATE sketches SET visibility = 'unlisted' WHERE id = ?")
      .run(ID);
    await savePending(REV2, REV1, 2_000);
    await sealEdit(db, ID, 3_000);

    const face = await sketch();
    expect(face.publishedRevision).toBe(REV2);
    expect(face.visibility).toBe("unlisted");
    expect((await countListing(db)).listed).toBe(0);
  });
});

describe("作者以外に見せる版の絞り込み", () => {
  it("listRevisions: 境を渡せば区切りまでに載った版だけ、null なら空、省けば全部", async () => {
    await save(ID, GIST, REV1, 1_000);
    await sealEdit(db, ID, 1_500);
    await save(ID, GIST, REV2, 2_000);

    const { sealedThrough } = await sketch();
    expect(
      (await listRevisions(db, GIST, 10, sealedThrough)).map((r) => r.revision)
    ).toEqual([REV1]);
    expect(await listRevisions(db, GIST, 10, null)).toEqual([]);
    expect((await listRevisions(db, GIST, 10)).map((r) => r.revision)).toEqual([
      REV2,
      REV1,
    ]);
  });

  it("一覧に載るのは作品の顔がある作品だけ (最初の編集の回の途中は載らない)", async () => {
    await save(ID, GIST, REV1, 1_000);
    expect((await countListing(db)).listed).toBe(0);
    await sealEdit(db, ID, 2_000);
    expect((await countListing(db)).listed).toBe(1);
  });
});

describe("migration 0046 (既存の作品は区切り済み)", () => {
  it("今の版を顔にし、台帳のいちばん新しい版の時刻までを見せる", () => {
    sqlite = new DatabaseSync(":memory:");
    const names = migrationNames();
    const at = names.findIndex((name) => name.startsWith("0046_"));
    expect(at).toBeGreaterThan(0);
    migrate(names.slice(0, at));
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (1, 'u', NULL, 0, 0);
       INSERT INTO sketches (id, owner_id, gist_id, title, visibility,
                             created_at, updated_at, current_revision,
                             thumbnail_revision, motion_thumbnail)
       VALUES ('saved', 1, 'g1', 't', 'public', 0, 0, 'r2', 'r1', NULL),
              ('empty', 1, NULL, 't', 'public', 0, 0, NULL, NULL, NULL);
       INSERT INTO gist_revisions (gist_id, revision, created_at)
       VALUES ('g1', 'r1', 100), ('g1', 'r2', 200);`
    );
    migrate(names.slice(at));

    const row = (id: string) =>
      sqlite
        .prepare(
          `SELECT published_revision, sealed_through, published_thumbnail_revision
             FROM sketches WHERE id = ?`
        )
        .get(id);
    expect(row("saved")).toEqual({
      published_revision: "r2",
      sealed_through: 200,
      published_thumbnail_revision: "r1",
    });
    expect(row("empty")).toEqual({
      published_revision: null,
      sealed_through: null,
      published_thumbnail_revision: null,
    });
  });
});
