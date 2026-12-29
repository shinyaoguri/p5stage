/**
 * Cast で映せる作品の判定 (#1213 / ADR 1109)。選択時の確認と、開始・差し替えの直前の確認の
 * 両方を、本物の API と D1 の移行で確かめる。中身の取り出し (R2・GitHub) だけを差し替える。
 */

import { environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import type { Sketch } from "../src/lib/sketches/sketch";
import { GET as select } from "../src/pages/api/cast/works/[id]/index";
import { POST as perform } from "../src/pages/api/cast/works/[id]/perform";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));
/** 配信へ渡った作品の「作者以外に見せる版」をそのまま返す。 */
vi.mock("../src/lib/sketches/delivery", () => ({
  resolveSketchContent: async (sketch: Sketch) =>
    sketch.publishedRevision === null
      ? { kind: "unsaved" }
      : {
          kind: "ready",
          files: { "index.html": "" },
          revision: sketch.publishedRevision,
        },
}));

const ALICE = 1;
const BOB = 2;
const OPEN = "AlicePublicWork0";
const HIDDEN = "AliceUnlisted000";
const DRAFT = "AliceDraftWork00";
const SEALED = "a".repeat(40);
const LATEST = "b".repeat(40);

let sql: ReturnType<typeof migratedSqlite>;
beforeEach(() => {
  viewer = ALICE;
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at)
     VALUES (${ALICE},'alice',1,1),(${BOB},'bob',1,1)`
  );
  for (const [id, visibility, published] of [
    [OPEN, "public", SEALED],
    [HIDDEN, "unlisted", SEALED],
    [DRAFT, "public", null],
  ] as const) {
    sql
      .prepare(
        `INSERT INTO sketches (id, owner_id, title, visibility, gist_id,
           current_revision, published_revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`
      )
      .run(id, ALICE, id, visibility, `gist-${id}`, LATEST, published);
  }
  Object.assign(env, environmentOrigins("production"), { DB: asD1(sql) });
  // Cast を提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する。
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

function call(id: string, method: "GET" | "POST", origin?: string) {
  const web = String(env.PUBLIC_WEB_ORIGIN);
  const url = new URL(`/api/cast/works/${id}`, web);
  const request = new Request(url, {
    method,
    headers: {
      Origin: origin ?? String(env.PUBLIC_CAST_ORIGIN),
      "Sec-Fetch-Site": "same-site",
    },
  });
  const context = { request, url, params: { id } };
  return (method === "GET" ? select : perform)(
    context as unknown as Parameters<typeof select>[0]
  );
}

/** 選択と開始の両方の答え。 */
async function both(id: string) {
  const answers = [await call(id, "GET"), await call(id, "POST")] as const;
  return Promise.all(
    answers.map(async (response) => {
      const body = (await response.json()) as { error?: string };
      return [response.status, body.error];
    })
  );
}

describe("映せる作品", () => {
  it("自作は、公開でも限定公開でも映せる", async () => {
    expect(await both(OPEN)).toEqual([
      [200, undefined],
      [200, undefined],
    ]);
    expect(await both(HIDDEN)).toEqual([
      [200, undefined],
      [200, undefined],
    ]);
  });

  it("他人の作品は公開中だけ。限定公開と無い作品は見分けが付かない", async () => {
    viewer = BOB;
    expect(await both(OPEN)).toEqual([
      [200, undefined],
      [200, undefined],
    ]);
    const refused = [
      [404, "work_unavailable"],
      [404, "work_unavailable"],
    ];
    expect(await both(HIDDEN)).toEqual(refused);
    expect(await both("NoSuchSketch0000")).toEqual(refused);
    expect(await both("../users")).toEqual(refused);
  });

  it("選んだ後に限定公開へ変わった他人の作品は、開始を断る", async () => {
    viewer = BOB;
    expect((await call(OPEN, "GET")).status).toBe(200);
    sql.exec(`UPDATE sketches SET visibility='unlisted' WHERE id='${OPEN}'`);
    expect((await call(OPEN, "POST")).status).toBe(404);
  });

  it("自作は最新の版を、他人の作品は作者以外に見せる版を映す", async () => {
    const own = (await (await call(OPEN, "POST")).json()) as object;
    expect(own).toMatchObject({ revision: LATEST, work: { own: true } });
    viewer = BOB;
    const others = (await (await call(OPEN, "POST")).json()) as object;
    expect(others).toMatchObject({
      revision: SEALED,
      work: { own: false, author: "alice" },
      assets: {},
    });
    expect((await call(DRAFT, "POST")).status).toBe(409);
  });
});

describe("上演してよい要求", () => {
  it("ログインしていない人には、公開の作品の、ほかの人に見せる版だけを渡す (#1114)", async () => {
    viewer = 0;
    expect((await call(OPEN, "GET")).status).toBe(200);
    expect(await (await call(OPEN, "POST")).json()).toMatchObject({
      revision: SEALED,
      work: { own: false },
    });
    expect(await both(HIDDEN)).toEqual([
      [404, "work_unavailable"],
      [404, "work_unavailable"],
    ]);
    expect((await call(DRAFT, "POST")).status).toBe(409);
  });

  it("段階を戻した環境では、自作でも断る", async () => {
    vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
      feature === "castPerforming" ? "beta" : "production"
    );
    expect(await both(OPEN)).toEqual([
      [403, "cast_unavailable"],
      [403, "cast_unavailable"],
    ]);
  });

  it("実行オリジンと別環境の Cast からの開始は断る", async () => {
    for (const origin of [
      "https://preview.p5stage.org",
      `https://c-${"a".repeat(26)}.p5stage.org`,
      environmentOrigins("beta").PUBLIC_CAST_ORIGIN,
    ]) {
      expect((await call(OPEN, "POST", origin)).status, origin).toBe(403);
    }
  });
});
