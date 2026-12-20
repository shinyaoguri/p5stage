/**
 * Gist へ後から送る作品 (#1014) の、閲覧時の再検証。
 *
 * 同期を始めた Gist は最新の版より遅れうる。閲覧時の再検証 (`delivery.ts` の `revalidate`) が
 * その Gist を「作者が GitHub で直接編集した版」と取り違えると、配信の版を遅れた版へ巻き戻し、
 * 区切りまで打つ。同期を始めた作品では Gist を読まず、確かめた時刻だけ進めることを確かめる。
 * 対照として、同期していない作品では同じ手順で Gist を読みに行く (このテストが再検証を
 * 踏めていること) も見る。
 *
 * E2E では踏めない: 保存のたびに確かめた時刻が進み、再検証は 10 分後まで起きない。
 */

import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startSync } from "../src/lib/sketches/gist-outbox";
import { resolveSketchContent } from "../src/lib/sketches/delivery";
import { putRevision } from "../src/lib/sketches/revision-store";
import { getSketch } from "../src/lib/sketches/store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  pending: [] as Promise<unknown>[],
}));

vi.mock("cloudflare:workers", () => ({
  env: mocks.env,
  waitUntil: (promise: Promise<unknown>) => void mocks.pending.push(promise),
}));

const OWNER = 7;
const SKETCH = "sk-delivery-push";
const GIST = "dddddddddddddddddddd";
/** Gist に届いている (遅れた) 版。 */
const SYNCED = "1".repeat(40);
/** p5stage が受け取った最新の版 (まだ Gist に無い)。 */
const LATEST = "2".repeat(40);
const NOW = Date.UTC(2026, 11, 17, 1, 0, 0);

let sqlite: DatabaseSync;
let db: D1Database;
let objects: Map<string, string>;
let gistReads: number;

beforeEach(async () => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  sqlite
    .prepare(
      "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, 'alice', NULL, 0, 0)"
    )
    .run(OWNER);
  // 区切りの付いた最新の版を配っていて、一度も確かめていない (再検証が走る状態)。
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, title, visibility, gist_id, current_revision, published_revision,
          revision_checked_at, created_at, updated_at)
       VALUES (?, ?, '作品', 'unlisted', ?, ?, ?, NULL, 0, 0)`
    )
    .run(SKETCH, OWNER, GIST, LATEST, LATEST);

  objects = new Map();
  const bucket = {
    put: async (key: string, value: string) => void objects.set(key, value),
    get: async (key: string) => {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
  } as unknown as R2Bucket;
  await putRevision(bucket, GIST, LATEST, { "sketch.js": "// latest\n" });

  Object.assign(mocks.env, {
    PUBLIC_WEB_ORIGIN: "http://localhost:4321",
    DB: db,
    CONTENT: bucket,
    GITHUB_TEST_ORIGIN: "http://127.0.0.1:9",
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "secret",
  });
  mocks.pending.length = 0;

  // GitHub の REST が返すのは遅れた版。
  gistReads = 0;
  vi.stubGlobal("fetch", (async () => {
    gistReads += 1;
    return Response.json({
      id: GIST,
      html_url: `https://gist.github.com/alice/${GIST}`,
      description: "作品 — p5stage",
      public: false,
      owner: { id: OWNER, login: "alice" },
      files: {
        "sketch.js": {
          filename: "sketch.js",
          content: "// synced\n",
          truncated: false,
        },
      },
      history: [{ version: SYNCED }],
    });
  }) as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function viewOnce() {
  const sketch = await getSketch(db, SKETCH);
  if (sketch === null) throw new Error("作品が無い");
  const content = await resolveSketchContent(sketch, NOW);
  await Promise.all(mocks.pending);
  return content;
}

const row = () =>
  sqlite
    .prepare(
      "SELECT current_revision, published_revision, revision_checked_at FROM sketches WHERE id = ?"
    )
    .get(SKETCH) as {
    current_revision: string;
    published_revision: string;
    revision_checked_at: number | null;
  };

describe("閲覧時の再検証 (#1014)", () => {
  it("同期を始めた作品では Gist を読まず、配信の版を巻き戻さない", async () => {
    expect(await startSync(db, GIST, OWNER, SYNCED, NOW)).toBe(true);

    const content = await viewOnce();

    expect(content).toMatchObject({ kind: "ready", revision: LATEST });
    expect(gistReads).toBe(0);
    expect(row()).toEqual({
      current_revision: LATEST,
      published_revision: LATEST,
      revision_checked_at: NOW,
    });
  });

  it("同期を始めた作品のコピーが無くても、遅れた Gist で埋めない", async () => {
    expect(await startSync(db, GIST, OWNER, SYNCED, NOW)).toBe(true);
    objects.clear();

    const content = await viewOnce();

    expect(content.kind).toBe("unavailable");
    expect(gistReads).toBe(0);
    expect(row().current_revision).toBe(LATEST);
  });

  it("同期していない作品では、今までどおり Gist を読んで確かめる (対照)", async () => {
    await viewOnce();

    expect(gistReads).toBeGreaterThan(0);
    expect(row().current_revision).toBe(SYNCED);
  });
});
