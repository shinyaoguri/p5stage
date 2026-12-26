/**
 * 1 人が使える量と、1 回の要求の大きさの上限 (#1283 / ADR 1283)。
 *
 * 件数・容量・1 日の量の判定は SQL の中にあるので、実際のマイグレーションを当てた SQLite で確かめる。
 * 「読んでから書く」形に戻ると、同時に来た要求が上限を超えて通る。どの判定も、読み取りを挟まずに
 * 作る関数だけを続けて呼び、上限で止まることを見る。
 */

import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

import { claimBlob, recordBlob, assetUsage } from "../src/lib/assets/store";
import { HEALTH_REUSE_MS, reuseRecent } from "../src/lib/health/recent";
import { JSON_BODY_BYTES, readJsonBody } from "../src/lib/http/api";
import {
  CREATION_LIMITS,
  CreationLimitError,
  assertCreatable,
} from "../src/lib/limits/creation";
import {
  DAILY_LIMITS,
  DAY_MS,
  spendDaily,
} from "../src/lib/limits/daily-usage";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../src/lib/limits/response";
import { createSketch, createSketchFromGist } from "../src/lib/sketches/store";
import { createStage } from "../src/lib/stages/store";
import type { StageInput } from "../src/lib/stages/model";
import type { CollectionInput } from "../src/lib/studios/studio";
import {
  createCollection,
  createStudio,
  duplicateStudio,
} from "../src/lib/studios/store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const USER = 1;
const OTHER = 2;
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;

function count(table: string): number {
  const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return Number(row?.n);
}

/** 1 文で `n` 行まで入れておく。上限の手前から始めるため。 */
function fill(insert: string, n: number): void {
  sqlite
    .prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?) ${insert}`
    )
    .run(n);
}

beforeEach(() => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  const user = sqlite.prepare(
    "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)"
  );
  user.run(USER, "author");
  user.run(OTHER, "other");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("作れる数の上限", () => {
  const sketch = {
    title: "作品",
    description: "",
    visibility: "unlisted",
  } as const;
  const studio = { title: "授業", description: "" };
  const stage: StageInput = {
    name: "舞台",
    visibility: "unlisted",
    scene: { solids: [], projectors: [], seat: [0, 0, 0] },
  };
  const collection: CollectionInput = {
    title: "第 1 回",
    description: "",
    deadlineAt: null,
    draft: false,
    hostsOnly: false,
    templateSketchId: null,
    opensAt: null,
    closeAtDeadline: false,
    entryLimit: null,
    publicOnly: false,
    shareWork: false,
  };

  it("作品は上限の数まで作れ、消した分は空く。ほかの人には響かない", async () => {
    fill(
      `INSERT INTO sketches (id, owner_id, title, description, visibility, created_at, updated_at)
       SELECT 'fill' || i, ${USER}, '', '', 'unlisted', 0, 0 FROM seq`,
      CREATION_LIMITS.sketch - 1
    );
    await createSketch(db, USER, sketch, NOW);
    await expect(createSketch(db, USER, sketch, NOW)).rejects.toThrow(
      CreationLimitError
    );
    await expect(
      createSketchFromGist(db, USER, sketch, "a".repeat(32), false, NOW)
    ).rejects.toThrow(CreationLimitError);
    await expect(assertCreatable(db, "sketch", USER)).rejects.toThrow(
      "1 人が持てる作品の数の上限 (5,000) に達しました"
    );
    expect(count("sketches")).toBe(CREATION_LIMITS.sketch);

    await createSketch(db, OTHER, sketch, NOW);
    sqlite.exec("UPDATE sketches SET deleted_at = 1 WHERE id = 'fill1'");
    await createSketch(db, USER, sketch, NOW);
  });

  it("ステージ", async () => {
    fill(
      `INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
       SELECT 'fill' || i, ${USER}, 'x', 'unlisted', '{}', 0, 0 FROM seq`,
      CREATION_LIMITS.stage - 1
    );
    await createStage(db, USER, stage);
    await expect(createStage(db, USER, stage)).rejects.toThrow(
      CreationLimitError
    );
    await createStage(db, OTHER, stage);
    expect(count("stages")).toBe(CREATION_LIMITS.stage + 1);
  });

  it("スタジオは複製でも超えず、作れなかったときに所属を残さない", async () => {
    const first = await createStudio(db, USER, studio, NOW);
    fill(
      `INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       SELECT 'fill' || i, ${USER}, '', '', 'token' || i, 0, 0 FROM seq`,
      CREATION_LIMITS.studio - 1
    );
    await expect(createStudio(db, USER, studio, NOW)).rejects.toThrow(
      CreationLimitError
    );
    await expect(
      duplicateStudio(db, first.studio.id, USER, studio, NOW)
    ).rejects.toThrow(CreationLimitError);
    expect(count("studios")).toBe(CREATION_LIMITS.studio);
    expect(count("studio_members")).toBe(1);
  });

  it("コレクション。主催でない人には上限を教えない", async () => {
    const { id } = (await createStudio(db, USER, studio, NOW)).studio;
    for (let i = 0; i < CREATION_LIMITS.collection; i += 1) {
      await createCollection(db, id, USER, collection, NOW);
    }
    await expect(
      createCollection(db, id, USER, collection, NOW)
    ).rejects.toThrow(CreationLimitError);
    expect(await createCollection(db, id, OTHER, collection, NOW)).toBeNull();
    expect(count("studio_collections")).toBe(CREATION_LIMITS.collection);
  });

  it("上限なら 409、違うエラーはそのまま投げる", async () => {
    const response = creationLimitResponse(new CreationLimitError("stage"));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "creation_limit" });
    expect(() => creationLimitResponse(new Error("別の失敗"))).toThrow(
      "別の失敗"
    );
  });
});

describe("素材の容量", () => {
  const blob = (name: string, size: number) => ({
    sha256: name.repeat(64),
    size,
    mime: "image/png" as const,
    createdAt: NOW,
  });

  it("使用量を読み直さずに続けて登録しても、上限を超えない", async () => {
    sqlite.exec(`UPDATE users SET asset_quota_bytes = 100 WHERE id = ${USER}`);
    expect(await recordBlob(db, USER, blob("a", 60))).toBe(true);
    expect(await recordBlob(db, USER, blob("b", 60))).toBe(false);
    expect(await recordBlob(db, USER, blob("c", 40))).toBe(true);
    expect(await recordBlob(db, USER, blob("d", 1))).toBe(false);
    expect((await assetUsage(db, USER)).bytes).toBe(100);

    // 持っているものの送り直しは、いっぱいでも通る。
    expect(await recordBlob(db, USER, blob("a", 60))).toBe(true);
    // 既にある実体を自分に計上するときも同じ。
    expect(await claimBlob(db, USER, blob("b", 60), NOW)).toBe(false);
    expect(await claimBlob(db, OTHER, blob("b", 60), NOW)).toBe(true);
  });
});

describe("1 日の量の上限", () => {
  it("種類と人ごとに合計し、超える分は足さず、日が変わると数え直す", async () => {
    const spend = (amount: number, now = NOW, user = USER) =>
      spendDaily(db, user, "upload", amount, now, 100);
    expect(await spend(60)).toBe(true);
    expect(await spend(60)).toBe(false);
    expect(await spend(40)).toBe(true);
    expect(await spend(1)).toBe(false);
    expect(await spend(60, NOW, OTHER)).toBe(true);
    expect(await spendDaily(db, USER, "create", 1, NOW)).toBe(true);

    expect(await spend(100, NOW + DAY_MS)).toBe(true);
    expect(await spend(1, NOW + DAY_MS)).toBe(false);
    expect(await spend(101, NOW + 2 * DAY_MS)).toBe(false);
    expect(count("daily_usage")).toBe(3);
  });

  it("超えたら 429 と、次の日までの秒数を返す", async () => {
    await spendDaily(db, USER, "create", DAILY_LIMITS.create, NOW);
    const midnight = (Math.floor(NOW / DAY_MS) + 1) * DAY_MS;
    const response = await checkDailyLimit(
      db,
      USER,
      "create",
      1,
      midnight - 5_000
    );
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("5");
    expect(await response?.json()).toMatchObject({
      error: "daily_create_limit",
    });
    expect(await checkDailyLimit(db, USER, "create", 1, midnight)).toBeNull();
  });

  it("数えられないときは通す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    sqlite.exec("DROP TABLE daily_usage");
    expect(await spendDaily(db, USER, "create", 1, NOW)).toBe(true);
    expect(error).toHaveBeenCalledOnce();
  });
});

describe("JSON の本文の大きさ", () => {
  const post = (body: string) =>
    new Request("https://p5stage.example/", { method: "POST", body });

  it("上限までは読み、超えたら 413、壊れていれば 400", async () => {
    expect(await readJsonBody(post('{"題":"作品"}'))).toEqual({
      body: { 題: "作品" },
    });
    const fits = JSON.stringify("a".repeat(JSON_BODY_BYTES - 2));
    expect(await readJsonBody(post(fits))).toHaveProperty("body");
    const over = await readJsonBody(post(`${fits} `));
    expect("response" in over && over.response.status).toBe(413);
    for (const broken of ["{", ""]) {
      const read = await readJsonBody(post(broken));
      expect("response" in read && read.response.status).toBe(400);
    }
  });

  it("口ごとに上限を広げられる", async () => {
    const read = await readJsonBody(
      post(JSON.stringify("a".repeat(JSON_BODY_BYTES))),
      JSON_BODY_BYTES * 2
    );
    expect(read).toHaveProperty("body");
  });
});

describe("ヘルスチェックの使い回し", () => {
  it("短い間は直前の結果を返し、過ぎたら確かめ直す", async () => {
    let now = 0;
    const run = vi.fn(() => Promise.resolve(now));
    const check = reuseRecent(run, HEALTH_REUSE_MS, () => now);
    expect(await check()).toBe(0);
    now = HEALTH_REUSE_MS - 1;
    expect(await check()).toBe(0);
    expect(run).toHaveBeenCalledOnce();
    now = HEALTH_REUSE_MS;
    expect(await check()).toBe(HEALTH_REUSE_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
