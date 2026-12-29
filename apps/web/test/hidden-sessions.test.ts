/**
 * 引っ込めた編集の回 (#1499 / ADR 0156 決定 3)。
 *
 * 約束: 引っ込めた回の版は、台帳の時刻で見ても SQL で見ても Gist の一覧の位置で見ても同じ答えで
 * 伏せる。作品の顔は伏せない。境が分からないときは伏せる側に倒す。
 */

import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  hiddenCommits,
  isHiddenEntry,
  readHiddenSessions,
  setSessionHidden,
  type HiddenSessions,
} from "../src/lib/sketches/hidden-sessions";
import {
  listRevisions,
  recordRevision,
} from "../src/lib/sketches/revision-log";
import { sealEdit } from "../src/lib/sketches/seal";
import {
  createSketchFromGist,
  getSketch,
  setCurrentRevision,
} from "../src/lib/sketches/store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const ID = "SSSSSSSSSSSSSSSS";
const GIST = "gist-hidden";
const EDITED = { fingerprint: "edited", template: false } as const;
const rev = (n: number): string => String(n).repeat(40);

let sqlite: DatabaseSync;
let db: D1Database;

async function save(n: number): Promise<void> {
  await recordRevision(db, GIST, rev(n), [], n * 100);
  await setCurrentRevision(db, ID, rev(n), null, n * 100, EDITED);
}

async function sketch() {
  const found = await getSketch(db, ID);
  if (found === null) throw new Error("作品が無い");
  return found;
}

/** 作者以外に並ぶ版の番号 (新しい順)。 */
async function listed(): Promise<number[]> {
  const list = await listRevisions(
    db,
    GIST,
    20,
    (await sketch()).sealedThrough,
    ID
  );
  return list.map((entry) => Number(entry.revision[0]));
}

beforeEach(async () => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  sqlite.exec(
    "INSERT INTO users(id,login,created_at,updated_at) VALUES(7,'author',0,0)"
  );
  await createSketchFromGist(
    db,
    7,
    { title: "t", description: "", visibility: "public" },
    GIST,
    true,
    0,
    null,
    ID
  );
  // 3 回に分けて 2 版ずつ: 1・2 / 3・4 / 5・6
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await save(n);
    if (n % 2 === 0) await sealEdit(db, ID, n * 100 + 1);
  }
});

describe("台帳の版", () => {
  it("引っ込めた回が無ければ何も伏せない", async () => {
    expect(await readHiddenSessions(db, await sketch())).toBeNull();
    expect(await listed()).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("引っ込めた回の版だけが並びから外れ、戻すと並ぶ", async () => {
    expect(await setSessionHidden(db, await sketch(), 2, true, 1)).toBe(true);
    expect(await listed()).toEqual([6, 5, 2, 1]);
    expect(await setSessionHidden(db, await sketch(), 2, false, 2)).toBe(true);
    expect(await listed()).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("作品の顔は見せたままで、次の回が区切られると前の顔も引っ込む", async () => {
    await setSessionHidden(db, await sketch(), 3, true, 1);
    expect(await listed()).toEqual([6, 4, 3, 2, 1]);
    await save(7);
    await sealEdit(db, ID, 701);
    expect(await listed()).toEqual([7, 4, 3, 2, 1]);
  });

  it("SQL と isHiddenEntry は同じ版を伏せる", async () => {
    await setSessionHidden(db, await sketch(), 1, true, 1);
    await setSessionHidden(db, await sketch(), 3, true, 1);
    const hidden = await readHiddenSessions(db, await sketch());
    const visible = [6, 5, 4, 3, 2, 1].filter(
      (n) => !isHiddenEntry(hidden, { revision: rev(n), createdAt: n * 100 })
    );
    expect(visible).toEqual([6, 4, 3]);
    expect(await listed()).toEqual(visible);
  });

  it("作品の ID を渡さない一覧 (作者の側) は絞らない", async () => {
    await setSessionHidden(db, await sketch(), 2, true, 1);
    expect(await listRevisions(db, GIST, 20)).toHaveLength(6);
  });
});

describe("setSessionHidden", () => {
  it("無い回は false", async () => {
    expect(await setSessionHidden(db, await sketch(), 9, true, 1)).toBe(false);
    expect(await setSessionHidden(db, await sketch(), 9, false, 1)).toBe(false);
  });

  it("その回の版から撮って外れたサムネイルだけ、回収を早める", async () => {
    const key = (n: number) => `thumbs/${ID}/${rev(n)}~abcd.png`;
    for (const n of [1, 3]) {
      sqlite
        .prepare("INSERT INTO thumbnail_retirements VALUES (?, ?, 9999)")
        .run(key(n), ID);
    }
    await setSessionHidden(db, await sketch(), 2, true, 500);
    const due = sqlite
      .prepare("SELECT key, due_at FROM thumbnail_retirements ORDER BY key")
      .all()
      .map((row) => ({ ...row }));
    expect(due).toEqual([
      { key: key(1), due_at: 9999 },
      { key: key(3), due_at: 500 },
    ]);
  });
});

describe("hiddenCommits (Gist の一覧の位置)", () => {
  const sessions = (
    list: readonly (readonly [string, boolean])[],
    face: string | null = null
  ): HiddenSessions => ({
    sketchId: ID,
    face,
    spans: list.map(([revision, hidden]) => ({
      after: null,
      through: null,
      revision,
      hidden,
    })),
  });
  const LIST = ["f", "e", "d", "c", "b", "a"];

  it("回の終わりの版から、前の回の終わりの手前までを伏せる", () => {
    const hidden = sessions([
      ["b", false],
      ["d", true],
      ["f", false],
    ]);
    expect(hiddenCommits(LIST, true, hidden)).toEqual([
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
  });

  it("作品の顔は伏せない", () => {
    const hidden = sessions(
      [
        ["b", false],
        ["f", true],
      ],
      "f"
    );
    expect(hiddenCommits(LIST, true, hidden)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("引っ込めた回の終わりが一覧に無ければ、入りうる範囲をすべて伏せる", () => {
    const hidden = sessions([
      ["b", false],
      ["x", true],
      ["f", false],
    ]);
    expect(hiddenCommits(LIST, true, hidden)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("続きがあるうちは、決められないものを null にする", () => {
    const hidden = sessions([
      ["b", true],
      ["d", false],
      ["f", false],
    ]);
    expect(hiddenCommits(["f", "e", "d", "c"], false, hidden)).toEqual([
      false,
      false,
      null,
      null,
    ]);
    // 古い側に引っ込めた回が無ければ、待たずに見せてよい。
    const newest = sessions([
      ["b", false],
      ["d", false],
      ["f", true],
    ]);
    expect(hiddenCommits(["f", "e", "d", "c"], false, newest)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
