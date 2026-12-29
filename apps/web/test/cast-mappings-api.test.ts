/**
 * Cast のマッピングの保存 (#1349)。本物の API と D1 の移行で、誰が読み書きでき、ステージの行が
 * 変わらないことを確かめる。
 */

import {
  defaultCastMapping,
  environmentOrigins,
  type CastMapping,
} from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  KEEP_INTERVAL_MS,
  MAX_KEPT,
  type KeptMapping,
  type StoredMapping,
} from "../src/lib/cast/mappings";
import { CREATION_LIMITS } from "../src/lib/limits/creation";
import * as phases from "../src/lib/release/stages";
import { parseStage } from "../src/lib/stages/model";
import { createStage } from "../src/lib/stages/store";
import { GET as read, PUT as save } from "../src/pages/api/cast/mappings/[id]";
import {
  GET as list,
  POST as create,
} from "../src/pages/api/cast/mappings/index";
import { GET as versions } from "../src/pages/api/cast/mappings/[id]/versions";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));

const ALICE = 1;
const BOB = 2;
const FULL_HD = { width: 1920, height: 1080 };
const mapping = defaultCastMapping(FULL_HD, [FULL_HD]);
const cover: CastMapping = { ...mapping, fit: "cover" };

let sql: ReturnType<typeof migratedSqlite>;
let stage: string;
beforeEach(async () => {
  viewer = ALICE;
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at)
     VALUES (${ALICE},'alice',1,1),(${BOB},'bob',1,1)`
  );
  const DB = asD1(sql);
  Object.assign(env, environmentOrigins("production"), { DB });
  // Cast を提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する。
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
  const input = parseStage({
    name: "展示室",
    visibility: "unlisted",
    scene: {
      solids: [
        {
          code: "A",
          kind: "box",
          name: "箱",
          pos: [0, 1, 0],
          params: { w: 2, h: 2, d: 2 },
        },
      ],
      projectors: [
        {
          pos: [0, 1, 5],
          target: [0, 1, 0],
          ...FULL_HD,
          throwRatio: 1,
          mount: "天井",
        },
      ],
      seat: [0, 0, 3],
    },
  });
  stage = (await createStage(DB, ALICE, input)).id;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

interface Call {
  readonly id?: string;
  readonly stage?: string;
  readonly body?: unknown;
  readonly origin?: string;
}

async function call(
  handler: typeof read,
  method: string,
  { id, stage: at = stage, body, origin }: Call = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const url = new URL(
    `/api/cast/mappings${id === undefined ? `?stage=${at}` : `/${id}`}`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const request = new Request(url, {
    method,
    headers: {
      Origin: origin ?? String(env.PUBLIC_CAST_ORIGIN),
      "Sec-Fetch-Site": origin === undefined ? "same-site" : "cross-site",
      "Content-Type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const response = (await handler({
    request,
    url,
    params: { id },
  } as unknown as Parameters<typeof read>[0])) as Response;
  return { status: response.status, body: await response.json() };
}

const input = (change: object = {}) => ({
  name: "正面",
  stageVersion: 1,
  stageShapeVersion: 1,
  mapping,
  ...change,
});

async function saved(change: object = {}): Promise<StoredMapping> {
  const { status, body } = await call(create, "POST", { body: input(change) });
  expect(status).toBe(201);
  return body as unknown as StoredMapping;
}

const stageRow = () => sql.prepare("SELECT * FROM stages").get();

describe("保存と読み込み", () => {
  it("保存した形・名前・合わせた版が、そのまま読める", async () => {
    const { id } = await saved({ name: "  正面  ", mapping: cover });
    expect((await call(read, "GET", { id })).body).toMatchObject({
      id,
      stageId: stage,
      owner: "alice",
      name: "正面",
      mapping: cover,
      revision: 1,
      stageVersion: 1,
      stageShapeVersion: 1,
    });
  });

  it("上書きは、読んだときの番号のままのときだけ。競合したら先の保存が残る", async () => {
    const { id } = await saved();
    const write = (revision: unknown, name: string) =>
      call(save, "PUT", { id, body: { ...input({ name }), revision } });
    expect(await write(1, "先")).toMatchObject({
      status: 200,
      body: { name: "先", revision: 2 },
    });
    for (const revision of [1, undefined, "2"]) {
      expect(await write(revision, "後")).toMatchObject({
        status: 409,
        body: { error: "conflict" },
      });
    }
    expect((await call(read, "GET", { id })).body.name).toBe("先");
  });

  it("映せない形・空の名前・まだ無い版は受けない", async () => {
    for (const change of [
      { name: "  " },
      { name: "あ".repeat(101) },
      { mapping: { ...mapping, outputs: [] } },
      { mapping: { ...mapping, version: 1 } },
      { stageVersion: 2 },
      { stageShapeVersion: 0 },
    ]) {
      const { status } = await call(create, "POST", { body: input(change) });
      expect(status, JSON.stringify(change)).toBe(400);
    }
    expect((await call(list, "GET")).body.mappings).toEqual([]);
  });

  it("新しい版が保存した形は、開かず上書きもしない", async () => {
    const { id } = await saved();
    sql.exec(`UPDATE cast_mappings SET mapping = '{"version":99}'`);
    for (const answer of [
      await call(read, "GET", { id }),
      await call(save, "PUT", { id, body: { ...input(), revision: 1 } }),
    ]) {
      expect(answer).toMatchObject({
        status: 409,
        body: { error: "mapping_unreadable" },
      });
    }
  });

  it("数の上限を超えて作れない", async () => {
    const insert = sql.prepare(
      `INSERT INTO cast_mappings (id, owner_id, stage_id, stage_version, stage_shape_version,
         name, mapping, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 'x', '{}', 1, 1)`
    );
    for (let index = 0; index < CREATION_LIMITS.mapping; index += 1)
      insert.run(`m-${index}`, ALICE, stage);
    expect(await call(create, "POST", { body: input() })).toMatchObject({
      status: 409,
      body: { error: "creation_limit" },
    });
    viewer = BOB;
    await saved();
  });
});

describe("ほかの人", () => {
  it("ID を知っていれば読めるが、一覧には出ず、上書きできない", async () => {
    const { id } = await saved();
    viewer = BOB;
    expect((await call(read, "GET", { id })).status).toBe(200);
    expect((await call(list, "GET")).body.mappings).toEqual([]);
    expect(
      await call(save, "PUT", { id, body: { ...input(), revision: 1 } })
    ).toMatchObject({ status: 403, body: { error: "forbidden" } });
  });

  it("自分のマッピングを保存しても、ステージの行は変わらない", async () => {
    const before = stageRow();
    viewer = BOB;
    const { id } = await saved({ mapping: cover });
    await call(save, "PUT", { id, body: { ...input(), revision: 1 } });
    expect((await call(list, "GET")).body.mappings).toMatchObject([
      { id, owner: "bob", revision: 2 },
    ]);
    expect(stageRow()).toEqual(before);
  });
});

describe("断る要求", () => {
  const everything = async (id: string, origin?: string) =>
    Promise.all([
      call(list, "GET", { origin }),
      call(read, "GET", { id, origin }),
      call(create, "POST", { body: input(), origin }),
      call(save, "PUT", { id, body: { ...input(), revision: 1 }, origin }),
    ]);

  it("ログインしていない人と、Cast を提供していない環境", async () => {
    const { id } = await saved();
    viewer = 0;
    // 開くだけなら、ログインは要らない (#1114)。
    expect((await everything(id)).map(({ status }) => status)).toEqual([
      401, 200, 401, 401,
    ]);
    viewer = ALICE;
    vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
      feature === "castPerforming" ? "dev" : "production"
    );
    for (const answer of await everything(id)) {
      expect(answer).toMatchObject({
        status: 403,
        body: { error: "cast_unavailable" },
      });
    }
  });

  it("よそのサイトからの書き込み", async () => {
    const { id } = await saved();
    const [, , created, updated] = await everything(id, "https://evil.example");
    expect([created.status, updated.status]).toEqual([403, 403]);
    expect((await call(read, "GET", { id })).body.revision).toBe(1);
  });

  it("無いステージと、ステージの閲覧を閉じている環境では、マッピングも見つからない", async () => {
    const { id } = await saved();
    const other = "00000000-0000-4000-8000-000000000000";
    expect(
      (await call(create, "POST", { stage: other, body: input() })).status
    ).toBe(404);
    viewer = BOB;
    vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
      feature === "stageViewing" ? "dev" : "production"
    );
    for (const { status } of await everything(id)) expect(status).toBe(404);
  });
});

describe("前の状態に戻すための控え (#1535)", () => {
  const DAY = 24 * 60 * 60_000;
  /** 見分けの付く形。 */
  const shape = (step: number): CastMapping =>
    defaultCastMapping({ width: 1000 + step, height: 1000 }, [FULL_HD]);
  let id: string;
  let revision: number;
  beforeEach(async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    ({ id, revision } = await saved({ mapping: shape(0) }));
  });
  async function write(step: number, change: object = {}): Promise<void> {
    const { status, body } = await call(save, "PUT", {
      id,
      body: { ...input({ mapping: shape(step), ...change }), revision },
    });
    expect(status).toBe(200);
    revision = body.revision as number;
  }
  const kept = async (): Promise<number[]> => {
    const { status, body } = await call(versions, "GET", { id });
    expect(status).toBe(200);
    return (body.versions as KeptMapping[]).map(
      ({ mapping: { canvas } }) => canvas.width - 1000
    );
  };

  it("続けて保存しても、控えは間を空けて増える", async () => {
    await write(1);
    await write(2);
    expect(await kept()).toEqual([0]);
    vi.advanceTimersByTime(KEEP_INTERVAL_MS);
    await write(3);
    await write(4);
    expect(await kept()).toEqual([2, 0]);
  });

  it("手を止めた後に崩しても、止める前の最後の形が、保存した時刻と一緒に残る", async () => {
    await write(1);
    vi.advanceTimersByTime(60_000);
    await write(2);
    const finished = Date.now();
    vi.advanceTimersByTime(DAY);
    await write(3);
    await write(4);
    const { body } = await call(versions, "GET", { id });
    expect((body.versions as KeptMapping[])[0]).toMatchObject({
      savedAt: finished,
      mapping: shape(2),
      stageVersion: 1,
      stageShapeVersion: 1,
    });
  });

  it("頼めば間によらず控え、同じ形は重ねて持たない", async () => {
    await write(1);
    await write(2, { keep: true });
    expect(await kept()).toEqual([1, 0]);
    // 0 に戻してから 2 に戻しても、増えるのは控えに無かった 2 だけ。
    await write(0, { keep: true });
    await write(2, { keep: true });
    expect(await kept()).toEqual([2, 1, 0]);
  });

  it("断られた保存では控えず、上限を超えたら古いものから消える", async () => {
    const { status } = await call(save, "PUT", {
      id,
      body: { ...input({ mapping: cover, keep: true }), revision: 99 },
    });
    expect(status).toBe(409);
    expect(await kept()).toEqual([]);
    for (let step = 1; step <= MAX_KEPT + 3; step++)
      await write(step, { keep: true });
    const left = await kept();
    expect(left).toHaveLength(MAX_KEPT);
    expect(left[0]).toBe(MAX_KEPT + 2);
    expect(left.at(-1)).toBe(3);
  });

  it("持ち主だけが見られる", async () => {
    await write(1);
    viewer = BOB;
    expect((await call(read, "GET", { id })).status).toBe(200);
    expect((await call(versions, "GET", { id })).status).toBe(403);
    viewer = 0;
    expect((await call(versions, "GET", { id })).status).toBe(401);
  });
});
