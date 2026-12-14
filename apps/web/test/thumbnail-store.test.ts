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
  retireThumbnailKey,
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
  const execute = (sql: string, args: SQLInputValue[]) => {
    const info = sqlite.prepare(sql).run(...args);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes) },
    };
  };
  const statement = (sql: string, args: SQLInputValue[]) => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => Promise.resolve(execute(sql, args)),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    // D1 の batch は 1 つのトランザクション。差し替えと予定表は同じ batch に乗る (ADR 0134)。
    batch: (statements: { sql: string; args: SQLInputValue[] }[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(({ sql, args }) => execute(sql, args));
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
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

/** 予定表 (`thumbnail_retirements`) の行。キーの順。 */
function retirements(): { key: string; sketch_id: string; due_at: number }[] {
  return sqlite
    .prepare(
      "SELECT key, sketch_id, due_at FROM thumbnail_retirements ORDER BY key"
    )
    .all() as { key: string; sketch_id: string; due_at: number }[];
}

/** 作品の顔を今の版に区切る (#679 — 区切りの SQL の代わりに列を直接書く)。 */
function sealCurrent(): void {
  sqlite
    .prepare(
      `UPDATE sketches SET published_revision = current_revision,
              published_thumbnail_revision = thumbnail_revision,
              published_motion_thumbnail = motion_thumbnail
        WHERE id = ?`
    )
    .run(SKETCH);
}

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
    const plan = planThumbnailUpload(seen!, OWNER, REV1, "image/png", "m1");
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

  it("自動の 1 本は、確かめた後に限定公開へ変えられていたら記さない", async () => {
    sqlite
      .prepare("UPDATE sketches SET visibility = 'unlisted' WHERE id = ?")
      .run(SKETCH);
    expect(
      await setMotionThumbnail(db, SKETCH, OWNER, motion(REV1), {
        onlyIfEmpty: true,
      })
    ).toBe(false);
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

describe("同じ版で撮り直す (撮影の印 — #891 / ADR 0134)", () => {
  const A = `${REV1}~a1`;
  const B = `${REV1}~b2`;

  it("列には識別子を入れ、照合は版の部分で行う", async () => {
    expect(await setThumbnailRevision(db, SKETCH, OWNER, A)).toBe(true);
    expect(thumbnailRevision()).toBe(A);
    expect(await setThumbnailRevision(db, SKETCH, OWNER, B)).toBe(true);
    expect(thumbnailRevision()).toBe(B);
  });

  it("版が進んでいたら、印が付いていても古い版の 1 枚は書かない (#215)", async () => {
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(await setThumbnailRevision(db, SKETCH, OWNER, A)).toBe(false);
    expect(thumbnailRevision()).toBeNull();
  });

  it("読めない識別子は書かずに投げる", async () => {
    await expect(
      setThumbnailRevision(db, SKETCH, OWNER, `${REV1}~../x`)
    ).rejects.toThrow();
    expect(thumbnailRevision()).toBeNull();
  });

  it("動画も版の部分で照合し、列には `<識別子>.<拡張子>` を入れる", async () => {
    const ref = { revision: A, mime: "video/mp4" } as const;
    expect(await setMotionThumbnail(db, SKETCH, OWNER, ref)).toBe(true);
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toEqual(ref);
  });
});

describe("差し替えの予定表 (#800 / ADR 0134)", () => {
  const A = `${REV1}~a1`;
  const B = `${REV1}~b2`;
  const DUE = 30 * 24 * 3600 * 1000 + 5;
  const motion = (revision: string) =>
    ({ revision, mime: "video/webm" }) as const;

  it("前の 1 枚が無ければ積まない", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: DUE });
    expect(retirements()).toEqual([]);
  });

  it("差し替えたら、外れた 1 枚 (前の識別子のキー) を期限つきで積む", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 1 });
    await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: DUE });
    expect(retirements()).toEqual([
      { key: `thumbs/${SKETCH}/${A}.png`, sketch_id: SKETCH, due_at: DUE },
    ]);
  });

  it("印の無い旧形式の 1 枚も、そのキーで積む", async () => {
    sqlite
      .prepare("UPDATE sketches SET thumbnail_revision = ? WHERE id = ?")
      .run(REV1, SKETCH);
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: DUE });
    expect(retirements().map((row) => row.key)).toEqual([
      `thumbs/${SKETCH}/${REV1}.png`,
    ]);
  });

  it("書けなかった (版が進んでいた・409) ときは積まない", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 1 });
    await setCurrentRevision(db, SKETCH, REV2, null, 1, EDITED);
    expect(
      await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: DUE })
    ).toBe(false);
    expect(retirements()).toEqual([]);
    expect(thumbnailRevision()).toBe(A);
  });

  it("書けなかった受け取りは、置いた 1 枚自身を積める (retireThumbnailKey)", async () => {
    const key = `thumbs/${SKETCH}/${B}.png`;
    await retireThumbnailKey(db, key, SKETCH, DUE);
    // 同じキーを二度積まない (先の期限のまま)。
    await retireThumbnailKey(db, key, SKETCH, DUE + 1);
    expect(retirements()).toEqual([
      { key, sketch_id: SKETCH, due_at: DUE },
    ]);
  });

  it("顔の 1 枚が今の 1 枚と違っていて一緒に進むなら、外れた顔の 1 枚も積む", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 1 });
    sealCurrent();
    // 区切りの後に今の 1 枚だけが別の値へずれていた (古いデータ)。
    sqlite
      .prepare("UPDATE sketches SET thumbnail_revision = ? WHERE id = ?")
      .run(`${REV1}~c3`, SKETCH);
    await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: DUE });
    expect(retirements().map((row) => row.key)).toEqual([
      `thumbs/${SKETCH}/${A}.png`,
      `thumbs/${SKETCH}/${REV1}~c3.png`,
    ]);
    expect((await getSketch(db, SKETCH))?.publishedThumbnailRevision).toBe(B);
  });

  it("顔の 1 枚が今の 1 枚と同じなら、二度は積まない", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 1 });
    sealCurrent();
    await setThumbnailRevision(db, SKETCH, OWNER, B, null, { retireAt: DUE });
    expect(retirements().map((row) => row.key)).toEqual([
      `thumbs/${SKETCH}/${A}.png`,
    ]);
  });

  it("onlyIfEmpty (自動の最初の 1 枚) は、今の 1 枚があれば書かず、積まない", async () => {
    await setThumbnailRevision(db, SKETCH, OWNER, A, null, { retireAt: 1 });
    expect(
      await setThumbnailRevision(db, SKETCH, OWNER, B, null, {
        retireAt: DUE,
        onlyIfEmpty: true,
      })
    ).toBe(false);
    expect(thumbnailRevision()).toBe(A);
    expect(retirements()).toEqual([]);
  });

  it("onlyIfEmpty でも、今の 1 枚が無ければ書く", async () => {
    expect(
      await setThumbnailRevision(db, SKETCH, OWNER, A, null, {
        onlyIfEmpty: true,
      })
    ).toBe(true);
    expect(thumbnailRevision()).toBe(A);
  });

  it("動画も差し替えで外れた 1 本を積む", async () => {
    await setMotionThumbnail(db, SKETCH, OWNER, motion(A), { retireAt: 1 });
    await setMotionThumbnail(db, SKETCH, OWNER, motion(B), { retireAt: DUE });
    expect(retirements()).toEqual([
      { key: `thumbs/${SKETCH}/${A}.webm`, sketch_id: SKETCH, due_at: DUE },
    ]);
  });

  it("作者が撮った動きは限定公開の作品にも書く。自動の 1 本は書かない", async () => {
    sqlite
      .prepare("UPDATE sketches SET visibility = 'unlisted' WHERE id = ?")
      .run(SKETCH);
    expect(
      await setMotionThumbnail(db, SKETCH, OWNER, motion(A), {
        onlyIfEmpty: true,
      })
    ).toBe(false);
    expect(await setMotionThumbnail(db, SKETCH, OWNER, motion(A))).toBe(true);
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toEqual(motion(A));
  });

  it("自動の 1 本は、動画が既にあれば書かない", async () => {
    await setMotionThumbnail(db, SKETCH, OWNER, motion(A));
    expect(
      await setMotionThumbnail(db, SKETCH, OWNER, motion(B), {
        onlyIfEmpty: true,
      })
    ).toBe(false);
    expect((await getSketch(db, SKETCH))?.motionThumbnail).toEqual(motion(A));
    expect(retirements()).toEqual([]);
  });
});
