/**
 * 編集の回の境目 (ADR 0156 決定 7) と、撮るのをやめた静止画の後始末 (ADR 1553)。
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、R2 は偽物。
 */

import { beforeEach, expect, it, vi } from "vitest";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env: Record<string, unknown> = {};
vi.mock("cloudflare:workers", () => ({ env }));
vi.mock("../src/lib/http/read-cache", () => ({
  invalidateFiles: () => Promise.resolve(),
}));

const { purgeSketchContent } = await import("../src/lib/sketches/purge");
const { recordRevision } = await import("../src/lib/sketches/revision-log");
const { sealEdit } = await import("../src/lib/sketches/seal");
const { sessionEnds } = await import("../src/lib/sketches/session-ends");
const { createSketchFromGist, deleteSketch, setCurrentRevision } =
  await import("../src/lib/sketches/store");

const ID = "SessionEnds00001";
const GIST = "gist-ends";
const AUTHOR = 7;
const EDITED = { fingerprint: "edited", template: false } as const;
const rev = (n: number): string => String(n).repeat(40);

let db: D1Database;
let sqlite: ReturnType<typeof migratedSqlite>;

async function save(n: number): Promise<void> {
  await recordRevision(db, GIST, rev(n), [], n * 100);
  await setCurrentRevision(db, ID, rev(n), null, n * 100, EDITED);
}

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
});

it("回の終わりの版にだけ境目の印を付ける", async () => {
  await save(1);
  await save(2);
  await sealEdit(db, ID, 201);
  await save(3);
  await sealEdit(db, ID, 301);
  await save(4);
  const ends = await sessionEnds(db, ID, [1, 2, 3, 4].map(rev));
  expect([...ends].sort()).toEqual([2, 3].map(rev));
  expect(await sessionEnds(db, ID, [])).toEqual(new Set());
});

it("作品を消すと、残っている静止画の行と画像も消える", async () => {
  sqlite
    .prepare(
      "INSERT INTO sketch_stills (sketch_id, revision_at, revision) VALUES (?, ?, ?)"
    )
    .run(ID, 100, rev(1));
  const other = "stills/OtherSketch00001/100-a.jpg";
  const keys = new Set([`stills/${ID}/100-${rev(1)}.jpg`, other]);
  Object.assign(env, {
    DB: db,
    CONTENT: {
      list: ({ prefix }: { prefix: string }) =>
        Promise.resolve({
          objects: [...keys]
            .filter((key) => key.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        }),
      delete: (gone: string | string[]) => {
        for (const key of [gone].flat()) keys.delete(key);
        return Promise.resolve();
      },
    },
  });

  const gistId = await deleteSketch(db, ID, AUTHOR, 5_000);
  await purgeSketchContent(ID, gistId);
  expect(sqlite.prepare("SELECT * FROM sketch_stills").all()).toEqual([]);
  expect([...keys]).toEqual([other]);
});
