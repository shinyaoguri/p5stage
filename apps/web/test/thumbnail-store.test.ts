/**
 * サムネイルが撮れている版を記す書き込み (Phase 4-4 / ADR 0019、#215)。
 *
 * 受け取りのエンドポイント (`/api/sketches/[id]/thumbnail`) は「送られてきた版が今の版か」を
 * D1 を読んで確かめてから R2 → D1 の順に書く。確かめてから書くまでの間に別のタブが
 * 保存して版を進めることがあるので、**書く文そのものが「まだその版か」を条件に持つ**
 * 必要がある。条件が無いと、後から着地した古い版のサムネイルが作品の顔を巻き戻す。
 *
 * SQL の中にある性質なので、Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを
 * すべて当てて、本物の文を流して確かめる (D1 も SQLite)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  getSketch,
  setCurrentRevision,
  setMotionThumbnail,
  setThumbnailRevision,
} from "../src/lib/sketches/store";
import {
  isThumbnailRejection,
  planThumbnailUpload,
} from "../src/lib/sketches/thumbnail";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      const info = sqlite.prepare(sql).run(...args);
      return Promise.resolve({
        results: [],
        success: true,
        meta: { changes: Number(info.changes) },
      });
    },
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const OWNER = 7;
const OTHER = 8;
const SKETCH = "AAAAAAAAAAAAAAAA";
const GIST = "gist0000000000000000000000000000";
const REV1 = "1111111111111111111111111111111111111111";
const REV2 = "2222222222222222222222222222222222222222";
/** 雛形でも派生元のままでもない版の判定 (#450)。ここでは一覧の判定を見ない。 */
const EDITED = { fingerprint: "edited", template: false } as const;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  // 番号の順に当てる (wrangler と同じ)。
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${OWNER}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
  );
  // 版 1 を配信中で、サムネイルはまだ無い作品。
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision)
       VALUES (?, ?, ?, 'sketch', 'public', 0, 0, ?)`
    )
    .run(SKETCH, OWNER, GIST, REV1);
});

function thumbnailRevision(): string | null {
  const row = sqlite
    .prepare("SELECT thumbnail_revision FROM sketches WHERE id = ?")
    .get(SKETCH) as { thumbnail_revision: string | null };
  return row.thumbnail_revision;
}

/** 受け取りのエンドポイントが確かめた後に、凍結 (ADR 0026) が着地した (#248)。 */
function freeze(): void {
  sqlite
    .prepare("UPDATE sketches SET gist_deleted_at = 1 WHERE id = ?")
    .run(SKETCH);
}

describe("setThumbnailRevision", () => {
  it("確かめた後に凍結されていたら記さない (#248)", async () => {
    freeze();
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV1)).toBe(false);
    expect(thumbnailRevision()).toBeNull();
  });

  it("今の版のサムネイルなら記す", async () => {
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV1)).toBe(true);
    expect(thumbnailRevision()).toBe(REV1);
  });

  it("持ち主でなければ書かない", async () => {
    expect(await setThumbnailRevision(db, SKETCH, OTHER, REV1)).toBe(false);
    expect(thumbnailRevision()).toBeNull();
  });

  it("確かめた後に別のタブが版を進めていたら、古い版で巻き戻さない (#215)", async () => {
    // タブ A: 版 1 のサムネイルを送る。受け取りのエンドポイントは「版 1 は今の版」と
    // 確かめる。
    const seen = await getSketch(db, SKETCH);
    expect(seen).not.toBeNull();
    const plan = planThumbnailUpload(seen!, OWNER, REV1, "image/png");
    expect(isThumbnailRejection(plan)).toBe(false);

    // タブ B: 版 2 を保存し、版 2 のサムネイルを記し終える。
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV2)).toBe(true);

    // タブ A の書き込みが遅れて着地する。版はもう 2 なので書かない。
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV1)).toBe(false);
    expect(thumbnailRevision()).toBe(REV2);
  });

  it("サムネイルがまだ無い作品でも、進んだ後の古い版は記さない", async () => {
    // 撮れない版が続いて、版 2 のサムネイルが無いまま版が進んだ場合。
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV1)).toBe(false);
    expect(thumbnailRevision()).toBeNull();
  });

  it("見え方をサムネイルと一緒に記し、読み戻せる (ADR 0040)", async () => {
    const layout = {
      viewport: { width: 800, height: 600 },
      canvas: { x: 0, y: 0, width: 400, height: 400 },
    };
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV1, layout)).toBe(
      true
    );
    expect((await getSketch(db, SKETCH))?.thumbnailLayout).toEqual(layout);
  });

  it("測れなかった新しい版のサムネイルは、前の版の見え方を引き継がない", async () => {
    const layout = {
      viewport: { width: 800, height: 600 },
      canvas: { x: 0, y: 0, width: 400, height: 400 },
    };
    await setThumbnailRevision(db, SKETCH, OWNER, REV1, layout);
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(await setThumbnailRevision(db, SKETCH, OWNER, REV2, null)).toBe(
      true
    );
    expect((await getSketch(db, SKETCH))?.thumbnailLayout).toBeNull();
  });

  it("台帳の値が読めなければ「測れていない」に倒す", async () => {
    sqlite
      .prepare("UPDATE sketches SET thumbnail_layout = ? WHERE id = ?")
      .run("800,600,0,0,400", SKETCH);
    expect((await getSketch(db, SKETCH))?.thumbnailLayout).toBeNull();
  });
});

describe("setMotionThumbnail (ADR 0042)", () => {
  const motion = (revision: string) =>
    ({ revision, mime: "video/webm" }) as const;

  it("公開作品の配信中の版なら記し、読み戻せる", async () => {
    expect(await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1))).toBe(
      true
    );
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toEqual(
      motion(REV1)
    );
  });

  it("持ち主でなければ書かない", async () => {
    expect(await setMotionThumbnail(db, SKETCH, OTHER, motion(REV1))).toBe(
      false
    );
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toBeNull();
  });

  it("版が進んでいたら古い版を記さない (#215 と同じ条件)", async () => {
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1))).toBe(
      false
    );
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toBeNull();
  });

  it("確かめた後に凍結されていたら記さない (#248)", async () => {
    freeze();
    expect(await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1))).toBe(
      false
    );
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toBeNull();
  });

  it("確かめた後に限定公開へ変えられていたら記さない", async () => {
    sqlite
      .prepare("UPDATE sketches SET visibility = 'unlisted' WHERE id = ?")
      .run(SKETCH);
    expect(await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1))).toBe(
      false
    );
  });

  it("静止画の版は動かさない (別々に持つ)", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, REV1);
    await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1));
    expect(thumbnailRevision()).toBe(REV1);
  });

  it("台帳の値が読めなければ「撮れていない」に倒す", async () => {
    sqlite
      .prepare("UPDATE sketches SET motion_thumbnail = ? WHERE id = ?")
      .run(`${REV1}.mov`, SKETCH);
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toBeNull();
  });
});
