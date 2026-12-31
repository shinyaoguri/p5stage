/**
 * サンプル作品 (`npm run seed:samples`) の定義と、そこから組み立てる SQL・中身。
 *
 * 種は D1 の制約や本体の検証を通らない形でも黙って入ってしまう (直に流すので)。
 * 「本体が作る作品と同じ形をしているか」をここで見て、画面で確かめるときに
 * 種の側の誤りを疑わずに済むようにする。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_SKETCH_FILES, validateSketchFiles } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import { parseStage } from "../../apps/web/src/lib/stages/model";
import { isInviteToken, isStudioId } from "../../apps/web/src/lib/studios/id";
import { isGistId } from "../../apps/web/src/lib/sketches/gist-ref";
import { isSketchId } from "../../apps/web/src/lib/sketches/id";
import { LISTED_SKETCH } from "../../apps/web/src/lib/sketches/listed";
import { parseTags } from "../../apps/web/src/lib/sketches/tags";
import {
  SAMPLE_STUDIO,
  SAMPLE_SKETCHES,
  SAMPLE_USERS,
} from "../samples/catalog";
import {
  CAPTURE_LAYOUT,
  sampleGistId,
  sampleGists,
  sampleObjects,
  sampleRevision,
  sampleSql,
  sampleTemplate,
} from "../samples/plan";
import SAMPLE_STAGES from "../samples/stages.json";

const SKETCHES_DIR = join(import.meta.dirname, "../samples/sketches");
const P5_VERSION = (
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../packages/shared/package.json"),
      "utf8"
    )
  ) as { devDependencies: { p5: string } }
).devDependencies.p5;

const NOW = Date.UTC(2026, 11, 7, 12);

describe("sampleTemplate", () => {
  it("新規スケッチの既定と同じ index.html と style.css を作る", () => {
    const template = sampleTemplate(P5_VERSION);
    expect(template["index.html"]).toBe(DEFAULT_SKETCH_FILES["index.html"]);
    expect(template["style.css"]).toBe(DEFAULT_SKETCH_FILES["style.css"]);
  });
});

describe("サンプルの定義", () => {
  const owners = new Set(SAMPLE_USERS.map((u) => u.login));

  it("作品 ID・Gist ID・リビジョンが本物と同じ形で、重ならない", () => {
    const ids = new Set<string>();
    const gists = new Set<string>();
    const revisions = new Set<string>();
    for (const sketch of SAMPLE_SKETCHES) {
      expect(isSketchId(sketch.id), sketch.id).toBe(true);
      expect(sketch.id.startsWith("Sample"), sketch.id).toBe(true);
      expect(isGistId(sampleGistId(sketch)), sketch.id).toBe(true);
      ids.add(sketch.id);
      gists.add(sampleGistId(sketch));
      sketch.versions.forEach((_, index) => {
        const revision = sampleRevision(sketch, index + 1);
        expect(revision).toMatch(/^[0-9a-f]{40}$/);
        revisions.add(revision);
      });
    }
    expect(ids.size).toBe(SAMPLE_SKETCHES.length);
    expect(gists.size).toBe(SAMPLE_SKETCHES.length);
    expect(revisions.size).toBe(
      SAMPLE_SKETCHES.reduce((n, s) => n + s.versions.length, 0)
    );
  });

  it("作者・いいねした人は定義にいる人で、自分の作品にはいいねしない", () => {
    for (const sketch of SAMPLE_SKETCHES) {
      expect(owners.has(sketch.owner), sketch.id).toBe(true);
      for (const login of sketch.likedBy) {
        expect(owners.has(login), `${sketch.id}: ${login}`).toBe(true);
        expect(login, sketch.id).not.toBe(sketch.owner);
      }
      expect(new Set(sketch.likedBy).size).toBe(sketch.likedBy.length);
    }
  });

  it("タグは本体の正規化を通った形のまま", () => {
    for (const sketch of SAMPLE_SKETCHES) {
      expect(parseTags(sketch.tags, "ja"), sketch.id).toEqual(sketch.tags);
    }
  });

  it("版は古い順に並び、どの版のコードもファイルがある", () => {
    for (const sketch of SAMPLE_SKETCHES) {
      expect(sketch.versions.length, sketch.id).toBeGreaterThan(0);
      const days = sketch.versions.map((v) => v.daysAgo);
      expect(days, sketch.id).toEqual([...days].sort((a, b) => b - a));
      for (const version of sketch.versions) {
        expect(existsSync(join(SKETCHES_DIR, version.file)), version.file).toBe(
          true
        );
      }
    }
  });

  it("派生は親より後に並び、親の版を指す", () => {
    const seen = new Map<string, (typeof SAMPLE_SKETCHES)[number]>();
    for (const sketch of SAMPLE_SKETCHES) {
      if (sketch.forkedFrom !== undefined) {
        const parent = seen.get(sketch.forkedFrom.id);
        expect(parent, `${sketch.id} の親が先に無い`).toBeDefined();
        if (parent === undefined) continue;
        expect(sketch.forkedFrom.version).toBeGreaterThanOrEqual(1);
        expect(sketch.forkedFrom.version).toBeLessThanOrEqual(
          parent.versions.length
        );
      }
      seen.set(sketch.id, sketch);
    }
  });

  it("確かめたい状態がそろっている (3 代の系譜・限定公開・凍結・複数版)", () => {
    const byId = new Map(SAMPLE_SKETCHES.map((s) => [s.id, s]));
    const depth = (id: string): number => {
      const parent = byId.get(id)?.forkedFrom?.id;
      return parent === undefined ? 1 : 1 + depth(parent);
    };
    expect(Math.max(...SAMPLE_SKETCHES.map((s) => depth(s.id)))).toBe(3);
    expect(SAMPLE_SKETCHES.some((s) => s.visibility === "unlisted")).toBe(true);
    expect(SAMPLE_SKETCHES.some((s) => s.frozen === true)).toBe(true);
    expect(SAMPLE_SKETCHES.some((s) => s.versions.length >= 3)).toBe(true);
  });

  it("スタジオの ID・招待トークンが本物と同じ形で、出した作品は定義にある作品", () => {
    expect(isStudioId(SAMPLE_STUDIO.id)).toBe(true);
    expect(isInviteToken(SAMPLE_STUDIO.inviteToken)).toBe(true);
    const ids = new Set(SAMPLE_SKETCHES.map((s) => s.id));
    for (const collection of SAMPLE_STUDIO.collections) {
      expect(isStudioId(collection.id), collection.id).toBe(true);
      for (const item of collection.items) {
        expect(ids.has(item.sketch), item.sketch).toBe(true);
      }
    }
  });
});

describe("見本のステージ", () => {
  it.each(SAMPLE_STAGES)("$name は本体の検査を通る形のまま", (stage) => {
    const parsed = parseStage({ ...stage, visibility: "public" });
    expect(parsed.scene).toMatchObject(stage.scene);
  });

  it("ID が重ならない", () => {
    expect(new Set(SAMPLE_STAGES.map((stage) => stage.id)).size).toBe(
      SAMPLE_STAGES.length
    );
  });
});

describe("sampleObjects", () => {
  const objects = sampleObjects(sampleTemplate(P5_VERSION), (file) =>
    readFileSync(join(SKETCHES_DIR, file), "utf8")
  );

  it("版ごとに 1 つ、スケッチとして成り立つ中身を作る", () => {
    expect(objects).toHaveLength(
      SAMPLE_SKETCHES.reduce((n, s) => n + s.versions.length, 0)
    );
    for (const object of objects) {
      expect(() => validateSketchFiles(object.files)).not.toThrow();
      expect(object.files["sketch.js"]).toContain("function setup()");
    }
  });

  it("同じ作品の版どうしはコードが違う (履歴で差が見える)", () => {
    for (const sketch of SAMPLE_SKETCHES) {
      const codes = objects
        .filter((o) => o.sketchId === sketch.id)
        .map((o) => o.files["sketch.js"]);
      expect(new Set(codes).size, sketch.id).toBe(codes.length);
    }
  });
});

describe("sampleGists", () => {
  const template = sampleTemplate(P5_VERSION);
  const read = (file: string) => readFileSync(join(SKETCHES_DIR, file), "utf8");
  const gists = sampleGists(template, read);
  const objects = sampleObjects(template, read);

  it("凍結していないサンプルの Gist を 1 つずつ置き、凍結のサンプルは置かない", () => {
    const live = SAMPLE_SKETCHES.filter((s) => s.frozen !== true);
    expect(live.length).toBeLessThan(SAMPLE_SKETCHES.length);
    expect(gists.map((g) => g.gistId)).toEqual(live.map(sampleGistId));
  });

  it("版と中身は R2 の今の版と同じ (派生の元の版が種と揃う)", () => {
    for (const sketch of SAMPLE_SKETCHES.filter((s) => s.frozen !== true)) {
      const gist = gists.find((g) => g.gistId === sampleGistId(sketch));
      const latest = sampleRevision(sketch, sketch.versions.length);
      expect(gist?.revision, sketch.id).toBe(latest);
      expect(gist?.files, sketch.id).toEqual(
        objects.find((o) => o.revision === latest)?.files
      );
    }
  });

  it("持ち主はサンプルの作者で、公開範囲は作品と同じ", () => {
    for (const sketch of SAMPLE_SKETCHES.filter((s) => s.frozen !== true)) {
      const gist = gists.find((g) => g.gistId === sampleGistId(sketch));
      expect(gist?.owner, sketch.id).toEqual(
        SAMPLE_USERS.find((u) => u.login === sketch.owner)
      );
      expect(gist?.isPublic, sketch.id).toBe(sketch.visibility === "public");
    }
  });
});

describe("sampleSql", () => {
  it("引用符を含む値を逃がす", () => {
    // 定義に引用符を足さずに確かめるため、SQL の中で値が閉じていることを数えて見る。
    const sql = sampleSql(NOW, new Set());
    const quotes = sql.replaceAll("''", "").match(/'/g)?.length ?? 0;
    expect(quotes % 2).toBe(0);
  });

  it("サムネイルを置けた作品だけに見え方を書く", () => {
    const [first, second] = SAMPLE_SKETCHES;
    if (first === undefined || second === undefined) throw new Error("空");
    const sql = sampleSql(NOW, new Set([first.id]));
    const rowOf = (id: string): string =>
      sql
        .split("INSERT INTO sketches")
        .find((part) => part.includes(`'${id}'`)) ?? "";
    expect(rowOf(first.id)).toContain(`'${CAPTURE_LAYOUT}'`);
    expect(rowOf(second.id)).not.toContain(`'${CAPTURE_LAYOUT}'`);
  });

  it("作品と利用者は消さずに上書きする (手元の自分のいいねを外部キーで詰まらせない)", () => {
    const sql = sampleSql(NOW, new Set());
    expect(sql).not.toMatch(/DELETE FROM (sketches|users|studios)\b/);
    expect(sql).not.toMatch(
      /INSERT OR REPLACE INTO (sketches|users|studios)\b/
    );
  });

  it("公開で凍結していないサンプルは、流し直しても本体の一覧に載る (#717)", () => {
    const migrations = join(import.meta.dirname, "../../apps/web/migrations");
    const db = new DatabaseSync(":memory:");
    for (const name of readdirSync(migrations)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      db.exec(readFileSync(join(migrations, name), "utf8"));
    }
    const listed = () =>
      db
        .prepare(`SELECT s.id FROM sketches s WHERE ${LISTED_SKETCH}`)
        .all()
        .map((row) => String(row.id))
        .sort();
    const expected = SAMPLE_SKETCHES.filter(
      (s) => s.visibility === "public" && s.frozen !== true
    )
      .map((s) => s.id)
      .sort();

    db.exec(sampleSql(NOW, new Set()));
    expect(listed()).toEqual(expected);

    // 手元で編集の回の途中のまま残した・雛形に戻したサンプルも、流し直せば元に戻る。
    db.exec(
      `UPDATE sketches SET published_revision = NULL, listing_hold = 'template',
                           published_listing_hold = 'template'`
    );
    db.exec(sampleSql(NOW, new Set()));
    expect(listed()).toEqual(expected);

    // 流し直しても検索の索引は作品と 1 対 1 のまま (作品の行を作り直さない — #782)。
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM sketch_search f
             JOIN sketches s ON s.rowid = f.rowid AND s.id = f.sketch_id`
        )
        .get()
    ).toEqual({ n: SAMPLE_SKETCHES.length });
    expect(db.prepare("SELECT COUNT(*) AS n FROM sketch_search").get()).toEqual(
      { n: SAMPLE_SKETCHES.length }
    );
  });
});
