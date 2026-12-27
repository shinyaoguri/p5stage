/**
 * 書く過程の早送り (#1511 / ADR 0156)。
 *
 * 約束: 作者以外に返す静止画は、区切りの付いた、引っ込めていない回のものだけ。引っ込めた回があることも
 * 漏らさない。作者には、引っ込めた回と静止画の無い回も返る。再生は引っ込めた回を飛ばす。
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、R2 は偽物。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env: Record<string, unknown> = {};
vi.mock("cloudflare:workers", () => ({ env }));

let viewer: number | null = null;
vi.mock("../src/lib/session/context", () => ({
  viewerIdOf: () => Promise.resolve(viewer),
}));

const list = await import("../src/pages/api/sketches/[id]/sessions/index");
const image = await import("../src/pages/api/sketches/[id]/stills/[name]");
const { setSessionHidden } =
  await import("../src/lib/sketches/hidden-sessions");
const { recordRevision } = await import("../src/lib/sketches/revision-log");
const { sealEdit } = await import("../src/lib/sketches/seal");
const { stillKey } = await import("../src/lib/sketches/stills");
const { recordStill } = await import("../src/lib/sketches/stills-store");
const { createSketchFromGist, getSketch, setCurrentRevision } =
  await import("../src/lib/sketches/store");
const { hasTimelapse, parseStillName, sessionEnds, stillUrl, thinFrames } =
  await import("../src/lib/sketches/timelapse");
const { frameInterval, nextPlayable, playable, timelapseStops } =
  await import("../src/lib/sketches/timelapse-stops");

const ID = "LapseSketch00001";
const GIST = "gist-lapse";
const AUTHOR = 7;
const EDITED = { fingerprint: "edited", template: false } as const;
const rev = (n: number): string => String(n).repeat(40);
const frame = (n: number) => ({ at: n * 100, revision: rev(n) });

let db: D1Database;
let sqlite: ReturnType<typeof migratedSqlite>;

async function sketch() {
  const found = await getSketch(db, ID);
  if (found === null) throw new Error("作品が無い");
  return found;
}

/** 版 `n` を保存し、`still` なら静止画も残す。 */
async function save(n: number, still = true): Promise<void> {
  await recordRevision(db, GIST, rev(n), [], n * 100);
  await setCurrentRevision(db, ID, rev(n), null, n * 100, EDITED);
  if (still)
    await recordStill(db, ID, { revisionAt: n * 100, revision: rev(n) });
}

async function sessions(as: number | null) {
  viewer = as;
  const response = await list.GET({
    params: { id: ID },
    request: new Request("https://p5stage.test/"),
  } as never);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return ((await response.json()) as { sessions: unknown[] }).sessions;
}

async function still(as: number | null, n: number) {
  viewer = as;
  const name = stillUrl(ID, frame(n)).split("/").pop();
  const response = await image.GET({
    params: { id: ID, name },
    request: new Request("https://p5stage.test/"),
  } as never);
  return [response.status, response.headers.get("cache-control")];
}

const SHOWN = [200, "private, max-age=600"];
const OWN = [200, "private, no-store"];
const NONE = [404, "private, no-store"];

beforeEach(async () => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  sqlite.exec(
    "INSERT INTO users(id,login,created_at,updated_at) VALUES(7,'author',0,0)"
  );
  await createSketchFromGist(
    db,
    AUTHOR,
    { title: "t", description: "", visibility: "public" },
    GIST,
    true,
    0,
    null,
    ID
  );
  // 1・2 / 3 (静止画なし) / 4・5 / 6 (区切りの前)
  await save(1);
  await save(2);
  await sealEdit(db, ID, 201);
  await save(3, false);
  await sealEdit(db, ID, 301);
  await save(4);
  await save(5);
  await sealEdit(db, ID, 501);
  await save(6);

  const keys = new Set(
    [1, 2, 4, 5, 6].map((n) =>
      stillKey(ID, { revisionAt: n * 100, revision: rev(n) })
    )
  );
  Object.assign(env, {
    DB: db,
    ENVIRONMENT: "production",
    CONTENT: {
      get: (key: string) =>
        Promise.resolve(keys.has(key) ? { body: "jpeg", size: 4 } : null),
    },
  });
});

describe("作者以外", () => {
  it("区切りの付いた回だけが古い順に並び、番号も静止画の無い回も出ない", async () => {
    expect(await sessions(null)).toEqual([
      { at: 200, frames: [frame(1), frame(2)] },
      { at: 500, frames: [frame(4), frame(5)] },
    ]);
    expect(await still(null, 1)).toEqual(SHOWN);
    expect(await still(null, 6)).toEqual(NONE);
    expect(await still(null, 3)).toEqual(NONE);
  });

  it("引っ込めた回は、顔の版の静止画も含めて、並びからも画像からも消える", async () => {
    await setSessionHidden(db, await sketch(), 3, true, 1);
    expect(await sessions(3)).toEqual([
      { at: 200, frames: [frame(1), frame(2)] },
    ]);
    expect(await still(3, 5)).toEqual(NONE);
    expect(await still(3, 2)).toEqual(SHOWN);
    expect(await hasTimelapse(db, await sketch())).toBe(true);
    await setSessionHidden(db, await sketch(), 1, true, 1);
    expect(await sessions(3)).toEqual([]);
    expect(await hasTimelapse(db, await sketch())).toBe(false);
  });

  it("凍結した作品の過程は見せない", async () => {
    sqlite.exec("UPDATE sketches SET gist_deleted_at = 1");
    expect(await sessions(null)).toEqual([]);
    expect(await still(null, 1)).toEqual(NONE);
  });
});

it("作者には、引っ込めた回と静止画の無い回も番号を付けて返す", async () => {
  await setSessionHidden(db, await sketch(), 1, true, 1);
  expect(await sessions(AUTHOR)).toEqual([
    { at: 200, seq: 1, hidden: true, frames: [frame(1), frame(2)] },
    { at: 300, seq: 2, hidden: false, frames: [] },
    { at: 500, seq: 3, hidden: false, frames: [frame(4), frame(5)] },
  ]);
  expect(await still(AUTHOR, 1)).toEqual(OWN);
  expect(await still(AUTHOR, 6)).toEqual(OWN);
});

it("回の終わりの版に境目の印を付ける", async () => {
  const ends = await sessionEnds(db, ID, [1, 2, 3, 4, 5, 6].map(rev));
  expect([...ends].sort()).toEqual([2, 3, 5].map(rev));
});

it("静止画の名前は、時刻と版の形だけを読む", () => {
  expect(parseStillName(`100-${rev(1)}.jpg`)).toEqual({
    revisionAt: 100,
    revision: rev(1),
  });
  for (const name of ["", `${rev(1)}.jpg`, `1-${rev(1)}.png`, "1-../x.jpg"]) {
    expect(parseStillName(name)).toBeNull();
  }
});

it("間引いても、最初と最後を残して枚数を超えない", () => {
  const many = Array.from({ length: 12 }, (_, index) => index);
  for (let max = 2; max <= 12; max += 1) {
    const kept = thinFrames(many, max);
    expect(kept).toHaveLength(max);
    expect([kept[0], kept.at(-1)]).toEqual([0, 11]);
  }
  expect(thinFrames(many, 1)).toEqual([11]);
  expect(thinFrames([], 1)).toEqual([]);
});

describe("バーの目盛り", () => {
  const stops = timelapseStops([
    { at: 200, seq: 1, hidden: true, frames: [frame(1), frame(2)] },
    { at: 300, seq: 2, hidden: false, frames: [] },
    { at: 500, seq: 3, hidden: false, frames: [frame(4), frame(5)] },
  ]);

  it("静止画の無い回も 1 つ置き、再生では引っ込めた回と一緒に飛ばす", () => {
    expect(stops.map((stop) => stop.session)).toEqual([0, 0, 1, 2, 2]);
    expect(playable(stops)).toHaveLength(2);
    expect(nextPlayable(stops, 0)).toBe(3);
    expect(nextPlayable(stops, 4)).toBe(4);
    expect(nextPlayable(stops, 5)).toBeNull();
  });

  it("1 コマの長さは枚数で縮み、動きを減らす設定では 1 秒", () => {
    expect(frameInterval(2, false)).toBe(450);
    expect(frameInterval(36, false)).toBe(250);
    expect(frameInterval(200, false)).toBe(125);
    expect(frameInterval(200, true)).toBe(1000);
  });
});
