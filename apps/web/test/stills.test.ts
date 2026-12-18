/**
 * 編集の回ごとの静止画 (#447 の段 2 / #1040 / ADR 0156 決定 5)。
 *
 * - 間引き方 (純関数): 上限ちょうどは消さない・超えたら最初と最後を残して詰まった所から消す
 * - 受け取りの API: 作者だけ・今の版だけ・JPEG だけ・大きさの上限
 * - 回とは時刻の境で結ぶ: 回をまたいだ静止画は、それぞれの回の中で数える
 * - 同じ回に同時に届いても、上限を割って消しすぎない
 * - 作品を消すと、表の行も R2 の画像も消える
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、R2 は偽物
 * (`live-frame-api.test.ts` と同じ作り)。区切りは本物の `sealEdit` で付ける。
 */

import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env: Record<string, unknown> = {};
vi.mock("cloudflare:workers", () => ({ env }));

/** ログインしている人。ヘッダの代わりに変数で渡す。 */
let viewer: number | null = null;
vi.mock("../src/lib/session/context", () => ({
  currentSession: () =>
    Promise.resolve(viewer === null ? null : { user: { id: viewer } }),
}));
// 画面の配信の共有 (Cache API) はここでは関わらない。
vi.mock("../src/lib/http/read-cache", () => ({
  invalidateFiles: () => Promise.resolve(),
}));

const { POST } = await import("../src/pages/api/sketches/[id]/stills");
const { purgeSketchContent } = await import("../src/lib/sketches/purge");
const { recordStill } = await import("../src/lib/sketches/stills-store");
const { sealEdit } = await import("../src/lib/sketches/seal");
const { deleteSketch } = await import("../src/lib/sketches/store");
const { MAX_STILLS_PER_SESSION, planStillThinning, stillKey, stillPrefix } =
  await import("../src/lib/sketches/stills");
const { THUMBNAIL_KEY_PREFIX } = await import("../src/lib/sketches/thumbnail");
const { LIVE_FRAME_KEY_PREFIX } = await import("../src/lib/live/live-frame");
const { REVISION_KEY_PREFIX } =
  await import("../src/lib/sketches/revision-store");

const ORIGIN = "https://p5stage.test";
const SKETCH = "StillSketch00001";
const GIST = "gist-still";
const AUTHOR = 2;
const OTHER = 3;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** 台帳の時刻 `at` に載った版 (時刻ごとに別の版)。 */
const revAt = (at: number) => at.toString(16).padStart(40, "0");

/** 台帳の時刻 `at` の版の静止画。 */
const stillAt = (at: number) => ({ revisionAt: at, revision: revAt(at) });

/** 時刻の並びを、静止画の組に。 */
const stillsAt = (...times: number[]) => times.map(stillAt);

let sqlite: DatabaseSync;
let db: D1Database;

/** 書いた順に覚える R2。 */
class FakeBucket {
  readonly objects = new Map<string, Uint8Array>();
  failDelete = false;
  put(key: string, bytes: Uint8Array) {
    this.objects.set(key, bytes);
    return Promise.resolve(null);
  }
  delete(keys: string | string[]) {
    if (this.failDelete) return Promise.reject(new Error("r2"));
    for (const key of [keys].flat()) this.objects.delete(key);
    return Promise.resolve();
  }
  list({ prefix }: { prefix: string }) {
    return Promise.resolve({
      objects: [...this.objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    });
  }
}

let bucket: FakeBucket;

beforeEach(() => {
  sqlite = migratedSqlite();
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${AUTHOR}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
       VALUES ('${SKETCH}', ${AUTHOR}, '${GIST}', 't', 'public', 0, 0);`
  );
  db = asD1(sqlite);
  bucket = new FakeBucket();
  Object.assign(env, {
    DB: db,
    CONTENT: bucket,
    LIVE_FRAME_RATE_LIMITER: {
      limit: () => Promise.resolve({ success: true }),
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** エディタの保存と同じく、台帳へ載せてから今の版を進める (区切らない)。 */
function save(at: number): string {
  const revision = revAt(at);
  sqlite
    .prepare(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)`
    )
    .run(GIST, revision, at);
  sqlite
    .prepare(`UPDATE sketches SET current_revision = ? WHERE id = ?`)
    .run(revision, SKETCH);
  return revision;
}

type Context = Parameters<typeof POST>[0];

function upload(
  options: {
    as?: number | null;
    rev?: string | null;
    body?: Uint8Array<ArrayBuffer>;
    type?: string;
    origin?: string;
    id?: string;
  } = {}
): Promise<Response> {
  const id = options.id ?? SKETCH;
  const rev = options.rev === undefined ? currentRevision() : options.rev;
  const query = rev === null ? "" : `?rev=${rev}`;
  const request = new Request(`${ORIGIN}/api/sketches/${id}/stills${query}`, {
    method: "POST",
    headers: {
      "Content-Type": options.type ?? "image/jpeg",
      Origin: options.origin ?? ORIGIN,
    },
    body: options.body ?? JPEG,
  });
  viewer = options.as === undefined ? AUTHOR : options.as;
  const context = { request, params: { id }, url: new URL(request.url) };
  return Promise.resolve(
    POST(context as unknown as Context)
  ) as Promise<Response>;
}

function currentRevision(): string {
  const row = sqlite
    .prepare(`SELECT current_revision FROM sketches WHERE id = ?`)
    .get(SKETCH) as { current_revision: string | null } | undefined;
  return row?.current_revision ?? "";
}

/** 保存して、その版の静止画を送る。 */
async function saveAndUpload(at: number): Promise<void> {
  save(at);
  expect((await upload()).status).toBe(204);
}

/** 表にある静止画の時刻 (古い順)。 */
function storedTimes(): number[] {
  return sqlite
    .prepare(
      `SELECT revision_at FROM sketch_stills WHERE sketch_id = ? ORDER BY revision_at`
    )
    .all(SKETCH)
    .map((row) => Number((row as { revision_at: number }).revision_at));
}

/** R2 にある静止画の時刻 (古い順)。 */
function bucketTimes(): number[] {
  return [...bucket.objects.keys()]
    .filter((key) => key.startsWith(stillPrefix(SKETCH)))
    .map((key) => Number(key.slice(stillPrefix(SKETCH).length).split("-")[0]))
    .sort((a, b) => a - b);
}

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => from + index);

describe("間引き方 (planStillThinning)", () => {
  it("上限ちょうどまでは何も消さない", () => {
    expect(planStillThinning(stillsAt(...range(1, 12)), 12)).toEqual([]);
    expect(planStillThinning([], 12)).toEqual([]);
  });

  it("超えたら、両隣の間が最も狭い 1 枚を消す (最初と最後は残す)", () => {
    // 39 の両隣 (38 と 40) の間が最も狭い。最初の 0 と最後の 40 は、すぐ隣が近くても残す。
    const stills = stillsAt(0, 1, 20, 38, 39, 40);
    expect(planStillThinning(stills, 5)).toEqual(stillsAt(39));
    // 39 の次は 1 と 38 の隙間が同じ 20 で、古い 1 から。
    expect(planStillThinning(stills, 2)).toEqual(stillsAt(39, 1, 38, 20));
  });

  it("同じ幅なら古い方から消し、並びの順に依らない", () => {
    const even = stillsAt(...range(0, 13).map((index) => index * 10));
    expect(planStillThinning(even, 12)).toEqual(stillsAt(10));
    expect(planStillThinning([...even].reverse(), 12)).toEqual(stillsAt(10));
  });

  it("上限が 2 未満なら、最初と最後を残せないので何も消さない", () => {
    expect(planStillThinning(stillsAt(1, 2, 3), 1)).toEqual([]);
  });

  it("上限は目安の 12 枚", () => {
    expect(MAX_STILLS_PER_SESSION).toBe(12);
  });
});

describe("置き場", () => {
  it("サムネイル・版のコピー・作業中の画像の前置きの外に置く (サムネイルの回収が見ない)", () => {
    const key = stillKey(SKETCH, stillAt(5));
    expect(key).toBe(`stills/${SKETCH}/5-${revAt(5)}.jpg`);
    for (const prefix of [
      THUMBNAIL_KEY_PREFIX,
      REVISION_KEY_PREFIX,
      LIVE_FRAME_KEY_PREFIX,
    ]) {
      expect(key.startsWith(prefix)).toBe(false);
    }
  });
});

describe("受け取り (POST)", () => {
  beforeEach(() => {
    save(100);
  });

  it("作者が今の版を JPEG で送ると、台帳の時刻で表と R2 に置く", async () => {
    const response = await upload();
    expect(response.status).toBe(204);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(storedTimes()).toEqual([100]);
    expect(bucket.objects.get(stillKey(SKETCH, stillAt(100)))).toEqual(JPEG);
  });

  it("同じ版を撮り直したら、行は増えず画像を上書きする", async () => {
    await upload();
    const next = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
    expect((await upload({ body: next })).status).toBe(204);
    expect(storedTimes()).toEqual([100]);
    expect([...bucket.objects.values()]).toEqual([next]);
  });

  it.each([
    ["他人の作品", { as: OTHER }, 404],
    ["無い作品", { id: "NoSuchSketch0001" }, 404],
    ["未ログイン", { as: null }, 401],
    ["別のサイトから", { origin: "https://evil.test" }, 403],
    ["今の版でない", { rev: revAt(99) }, 409],
    ["版の指定が無い", { rev: null }, 409],
    ["形式の名乗りが違う", { type: "image/png" }, 415],
    ["中身が JPEG でない", { body: new Uint8Array([1, 2, 3]) }, 400],
    ["空", { body: new Uint8Array(0) }, 400],
    ["大きすぎる", { body: new Uint8Array(512 * 1024 + 1).fill(255) }, 413],
  ])("%s は置かない", async (_label, options, status) => {
    expect((await upload(options)).status).toBe(status);
    expect(storedTimes()).toEqual([]);
    expect(bucket.objects.size).toBe(0);
  });

  it("今の版が台帳に無ければ置かない", async () => {
    sqlite.exec(
      `UPDATE sketches SET current_revision = '${revAt(7)}' WHERE id = '${SKETCH}'`
    );
    expect((await upload()).status).toBe(409);
    expect(bucket.objects.size).toBe(0);
  });

  it("消した作品には置かない", async () => {
    sqlite.exec(`UPDATE sketches SET deleted_at = 1`);
    expect((await upload()).status).toBe(404);
    expect(bucket.objects.size).toBe(0);
  });

  it("頻度の上限を超えたら置かない (作業中の画像と鍵を分けて数える)", async () => {
    const limit = vi.fn().mockResolvedValue({ success: false });
    Object.assign(env, { LIVE_FRAME_RATE_LIMITER: { limit } });
    expect((await upload()).status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: `still:${String(AUTHOR)}` });
    expect(bucket.objects.size).toBe(0);
  });
});

describe("回ごとの上限", () => {
  it("12 枚目までは残し、13 枚目で最初と最後を残して 1 枚消す", async () => {
    for (const at of range(1, 12)) await saveAndUpload(at * 10);
    expect(storedTimes()).toEqual(range(1, 12).map((index) => index * 10));

    await saveAndUpload(130);
    const kept = storedTimes();
    expect(kept).toHaveLength(12);
    expect(kept[0]).toBe(10);
    expect(kept.at(-1)).toBe(130);
    // 間引いた画像も R2 から消える。
    expect(bucketTimes()).toEqual(kept);
  });

  it("回をまたいだ静止画は、それぞれの回の中で数える", async () => {
    for (const at of range(1, 12)) await saveAndUpload(at);
    expect((await sealEdit(db, SKETCH, 1_000))?.kind).toBe("sealed");

    // 区切った後の回は新しく数え始める。前の回の 12 枚と合わせて 24 枚になっても消さない。
    for (const at of range(101, 12)) await saveAndUpload(at);
    expect(storedTimes()).toHaveLength(24);

    // 13 枚目は今の回の中で間引く。前の回には触れない。
    await saveAndUpload(113);
    const kept = storedTimes();
    expect(kept.filter((at) => at <= 12)).toEqual(range(1, 12));
    const current = kept.filter((at) => at > 100);
    expect(current).toHaveLength(12);
    expect(current[0]).toBe(101);
    expect(current.at(-1)).toBe(113);
  });

  it("後から届いた前の回の版の静止画は、前の回の中で数える", async () => {
    for (const at of range(1, 12)) await saveAndUpload(at * 10);
    await sealEdit(db, SKETCH, 1_000);
    for (const at of range(1001, 12)) await saveAndUpload(at);

    // 前の回の版の静止画が後から 1 枚届く。前の回が 13 枚になって間引かれ、今の回は 12 枚のまま。
    await recordStill(db, SKETCH, stillAt(65));
    const kept = storedTimes();
    expect(kept.filter((at) => at <= 120)).toHaveLength(12);
    expect(kept.filter((at) => at > 1000)).toEqual(range(1001, 12));
  });

  it("同じ回に同時に届いても、上限を割って消しすぎない", async () => {
    // A が 1 枚足して 13 枚を読み、149 を消そうとしている間に、B が 1 枚足して 14 枚から
    // 152 と 60 を消し終えた。A の 149 を消すと 11 枚になってしまう。
    const base = [5, 14, 30, 44, 60, 64, 82, 87, 104, 116, 133, 149];
    for (const still of stillsAt(...base)) {
      sqlite
        .prepare(
          `INSERT INTO sketch_stills (sketch_id, revision_at, revision) VALUES (?, ?, ?)`
        )
        .run(SKETCH, still.revisionAt, still.revision);
    }
    let batches = 0;
    const racing = {
      prepare: (sql: string) => db.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        batches += 1;
        if (batches === 2) {
          const other = await recordStill(db, SKETCH, stillAt(166));
          expect(other).toEqual(stillsAt(152, 60));
        }
        return db.batch(statements);
      },
    } as unknown as D1Database;

    const dropped = await recordStill(racing, SKETCH, stillAt(152));
    expect(dropped).toEqual([]);
    expect(storedTimes()).toHaveLength(12);
    expect(storedTimes()).toContain(149);
  });

  it("間引いた画像を消し損ねても、受け取りは通る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const at of range(1, 12)) await saveAndUpload(at);
    bucket.failDelete = true;
    await saveAndUpload(13);
    expect(storedTimes()).toHaveLength(12);
    // 表から外れた画像は R2 に残るが、誰にも辿れない (作品を消すと前置きごと消える)。
    expect(bucketTimes()).toHaveLength(13);
  });
});

describe("作品を消すと", () => {
  it("表の行と R2 の画像が消える", async () => {
    for (const at of range(1, 3)) await saveAndUpload(at);
    // 間引いたのに消し損ねた画像も前置きごと消える。
    bucket.objects.set(`${stillPrefix(SKETCH)}0-orphan.jpg`, JPEG);
    const other = `${stillPrefix("OtherSketch00001")}1-${revAt(1)}.jpg`;
    bucket.objects.set(other, JPEG);

    const gistId = await deleteSketch(db, SKETCH, AUTHOR, 5_000);
    expect(gistId).toBe(GIST);
    expect(storedTimes()).toEqual([]);

    await purgeSketchContent(SKETCH, gistId);
    expect(bucketTimes()).toEqual([]);
    expect(bucket.objects.has(other)).toBe(true);
  });
});
