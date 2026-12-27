/**
 * 止まった Gist の同期を再開するエンドポイント (`POST /api/sketches/[id]/sync` — #1219)。
 *
 * 解消そのものは `gist-resolve*.test.ts` が見る。ここは、作者だけが使えること、断ったときに何も
 * 書き換えないこと、足した版を配信へ進めて作者の送り手を急ぎで起こすことを、実物のハンドラで確かめる。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stopSync } from "../src/lib/sketches/gist-outbox";

import {
  ALICE,
  GIST,
  js,
  SKETCH,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

const env = vi.hoisted((): Record<string, unknown> => ({}));
const viewer = vi.hoisted((): { id: number | null } => ({ id: null }));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "http://127.0.0.1:9", web: "", git: "" }),
  currentSession: async () =>
    viewer.id === null
      ? null
      : {
          user: { id: viewer.id, login: "viewer", avatarUrl: null },
          token: "token",
        },
}));

let bench: SyncBench;
/** 作者の送り手を起こした呼び出し (作者・急ぎか)。 */
let woken: [number, boolean][];
let logs: string[];

beforeEach(async () => {
  bench = await syncBench();
  woken = [];
  logs = [];
  viewer.id = ALICE;
  Object.assign(env, environmentOrigins("production"), {
    DB: bench.db,
    CONTENT: bench.bucket,
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null) }),
    },
    GIST_SYNC_QUEUE: {
      idFromName: (name: string) => name,
      get: () => ({
        wake: async (userId: number, urgent: boolean) => {
          woken.push([userId, urgent]);
          return { signedOut: false };
        },
      }),
    },
  });
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    logs.push(line);
  });
});
afterEach(() => {
  bench.dispose();
  for (const key of Object.keys(env)) delete env[key];
});

const post = (body: unknown, options: Sending = {}) =>
  send(() => import("../src/pages/api/sketches/[id]/sync"), body, options);

interface Sending {
  id?: string;
  origin?: string;
}

async function send(
  load: () => Promise<unknown>,
  body: unknown,
  { id = SKETCH, origin }: Sending = {}
) {
  const { POST } = (await load()) as { POST: APIRoute };
  const url = new URL(
    `/api/sketches/${id}/sync`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const request = new Request(url, {
    method: "POST",
    headers: {
      Origin: origin ?? url.origin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const response = (await POST({
    request,
    url,
    params: { id },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  const text = await response.text();
  const {
    error,
    message,
    id: made,
  } = (text === "" ? {} : JSON.parse(text)) as {
    error?: string;
    message?: string;
    id?: string;
  };
  return {
    status: response.status,
    error,
    message,
    ...(made === undefined ? {} : { id: made }),
  };
}

/** 同じファイルを両側で変えて止める。画面が見せる先端と版を返す。 */
async function conflict() {
  await bench.save(js("// P5STAGE\n"));
  bench.gist.edit({ "sketch.js": "// GITHUB\n" });
  await bench.step();
  const { tip, revision } = await bench.open();
  return { tip, revision };
}

const currentRevision = () =>
  bench.rows<{ current_revision: string }>(
    "SELECT current_revision FROM sketches"
  )[0]?.current_revision;

describe("POST /api/sketches/[id]/sync", () => {
  it("選んだ結果の版へ配信を進め、作者の送り手を急ぎで起こす", async () => {
    const shown = await conflict();
    const choices = { "sketch.js": "github" };
    expect(await post({ ...shown, choices })).toMatchObject({ status: 204 });
    expect(woken).toEqual([[ALICE, true]]);
    expect((await bench.step()).kind).toBe("synced");
    expect(currentRevision()).toBe(bench.gist.tip());
    expect(logs).toContain(
      `gist-sync-resolved ${JSON.stringify({
        userId: ALICE,
        gistId: GIST,
        revisions: 1,
        added: true,
      })}`
    );
  });

  it("選ぶものが無い止まり方なら、控えのまま再開する", async () => {
    const saved = await bench.save(js("// 1\n"));
    await stopSync(bench.db, GIST, "rejected", bench.base, Date.now());
    expect(
      await post({ tip: null, revision: null, choices: {} })
    ).toMatchObject({ status: 204 });
    expect(woken).toEqual([[ALICE, true]]);
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.tip()).toBe(saved);
  });

  it.each([
    ["作者以外", ALICE + 1, 404, "not_found"],
    ["ログインしていない人", null, 401, "unauthorized"],
  ])("%s は再開できず、何も変わらない", async (_, id, status, error) => {
    const shown = await conflict();
    const before = bench.snapshot();
    viewer.id = id;
    expect(
      await post({ ...shown, choices: { "sketch.js": "github" } })
    ).toMatchObject({ status, error });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("無い作品・ほかのサイトからの要求・規約に同意していない作者も断る", async () => {
    const shown = await conflict();
    const before = bench.snapshot();
    const body = { ...shown, choices: { "sketch.js": "github" } };
    expect(await post(body, { id: "x".repeat(16) })).toMatchObject({
      status: 404,
    });
    expect(await post(body, { origin: "https://evil.example" })).toMatchObject({
      status: 403,
    });
    env.TERMS_VERSION = "2026-12-01";
    expect(await post(body)).toMatchObject({
      status: 403,
      error: "terms_required",
    });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("開いた後に Gist が動いていたら 409、選び残しは 400 で、何も変わらない", async () => {
    const shown = await conflict();
    expect(await post({ ...shown, choices: {} })).toMatchObject({
      status: 400,
      error: "sync_unchosen",
      message: expect.stringContaining("sketch.js") as unknown,
    });
    bench.gist.edit({ "sketch.js": "// GITHUB_AGAIN\n" });
    const before = bench.snapshot();
    expect(
      await post({ ...shown, choices: { "sketch.js": "p5stage" } })
    ).toMatchObject({ status: 409, error: "sync_moved" });
    expect(bench.snapshot()).toEqual(before);
    expect(woken).toEqual([]);
  });

  it("Gist が消えた作品は断る", async () => {
    const shown = await conflict();
    bench.sqlite.exec("UPDATE sketches SET gist_deleted_at = 1");
    expect(
      await post({ ...shown, choices: { "sketch.js": "github" } })
    ).toMatchObject({ status: 409, error: "gist_deleted" });
  });

  it.each([
    ["本文が無い", null],
    ["版の ID でない", { tip: "x", revision: "x", choices: {} }],
    ["片方だけ", { tip: "a".repeat(40), revision: null, choices: {} }],
    ["知らない側", { tip: null, revision: null, choices: { a: "both" } }],
  ])("形の違う要求 (%s) は 400", async (_, body) => {
    expect(await post(body)).toMatchObject({
      status: 400,
      error: "invalid_body",
    });
  });
});

describe("POST /api/sketches/[id]/sync/copy (#1230)", () => {
  const copy = (body: unknown, options: Sending = {}) =>
    send(
      () => import("../src/pages/api/sketches/[id]/sync/copy"),
      body,
      options
    );
  /** 新しく作られた Gist のファイルと、消された Gist の ID。 */
  let created: Record<string, { content: string }>[];
  let deleted: string[];

  beforeEach(() => {
    created = [];
    deleted = [];
    const github = globalThis.fetch;
    vi.stubGlobal("fetch", (async (resource, init) => {
      const url = new URL(String(resource));
      if (init?.method === "DELETE") {
        deleted.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== "/gists") return github(resource, init);
      const { files } = JSON.parse(String(init?.body)) as {
        files: Record<string, { content: string }>;
      };
      created.push(files);
      const gistId = String(created.length).repeat(20);
      return Response.json({
        id: gistId,
        html_url: `https://gist.example/${gistId}`,
        public: false,
        owner: { id: ALICE },
        history: [
          { version: "c".repeat(40), committed_at: "2026-12-23T00:00:00Z" },
        ],
      });
    }) as typeof fetch);
  });

  const copies = () =>
    bench.rows<Record<string, unknown>>(
      `SELECT id, title, visibility, gist_id, forked_from_revision
         FROM sketches WHERE forked_from_sketch_id = '${SKETCH}'`
    );

  it("GitHub の側を限定公開の新しい作品にし、元の作品は p5stage の側で再開できる", async () => {
    bench.sqlite.exec(
      `UPDATE sketches SET visibility = 'public', title = '${"長".repeat(100)}';
       INSERT INTO sketch_tags (sketch_id, tag, position) VALUES ('${SKETCH}', 'wave', 0)`
    );
    const shown = await conflict();
    const made = await copy({ tip: shown.tip });
    expect(made).toMatchObject({ status: 201 });
    expect(copies()).toEqual([
      {
        id: made.id,
        title: `${"長".repeat(91)} (GitHub)`,
        visibility: "unlisted",
        gist_id: "1".repeat(20),
        forked_from_revision: shown.tip,
      },
    ]);
    expect(created[0]?.["sketch.js"]?.content).toBe("// GITHUB\n");
    expect(created[0]).toHaveProperty("LICENSE");
    expect(
      bench.rows(`SELECT tag FROM sketch_tags WHERE sketch_id = '${made.id}'`)
    ).toEqual([{ tag: "wave" }]);

    // 元の作品は止まったまま。作者が選ぶと、どちらの版も履歴に残って再開する。
    expect(woken).toEqual([]);
    expect(
      await post({ ...shown, choices: { "sketch.js": "p5stage" } })
    ).toMatchObject({ status: 204 });
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.show(bench.gist.tip(), "sketch.js")).toBe("// P5STAGE\n");
    expect(bench.gist.history()).toContain(shown.tip);
  });

  it("二重に押しても 1 つしか作らず、同じ作品を返す", async () => {
    const { tip } = await conflict();
    const both = await Promise.all([copy({ tip }), copy({ tip })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 201]);
    expect(both[0].id).toBe(both[1].id);
    expect(copies()).toHaveLength(1);
    // 負けたほうの Gist は、作者のアカウントに残さない。
    expect(created).toHaveLength(2);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).not.toContain(String(copies()[0]?.gist_id));

    expect(await copy({ tip })).toMatchObject({ status: 200, id: both[0].id });
    expect(created).toHaveLength(2);
    // 作者が消した後なら、もう一度作れる。
    bench.sqlite.exec(
      `UPDATE sketches SET deleted_at = 1 WHERE id = '${both[0].id}'`
    );
    expect(await copy({ tip })).toMatchObject({ status: 201 });
  });

  it("画面を開いた後に Gist が動いていたら、何も作らずに知らせる", async () => {
    const { tip } = await conflict();
    bench.gist.edit({ "sketch.js": "// GITHUB_AGAIN\n" });
    const before = bench.snapshot();
    expect(await copy({ tip })).toMatchObject({
      status: 409,
      error: "sync_moved",
    });
    expect(bench.snapshot()).toEqual(before);
    expect(created).toEqual([]);
  });

  it.each([
    [
      "作者が持たない素材",
      {
        "assets.json": JSON.stringify({
          version: 1,
          assets: {
            "a.png": { sha256: "a".repeat(64), size: 1, mime: "image/png" },
          },
        }),
      },
      "sync_copy_invalid",
      "アセット",
    ],
    [
      "読めないファイル",
      { "photo.png": new Uint8Array([0x89, 0x50, 0xff, 0xfe, 0]) },
      "sync_copy_unreadable",
      "photo.png",
    ],
    [
      "ファイル数の上限",
      Object.fromEntries(
        Array.from({ length: 297 }, (_, i) => [`f${i}.js`, "// f\n"])
      ),
      "sync_copy_invalid",
      "ファイル",
    ],
  ])("%s があれば理由を言って断る", async (_, edit, error, reason) => {
    await bench.save(js("// P5STAGE\n"));
    bench.gist.edit({ "sketch.js": "// GITHUB\n", ...edit });
    await bench.step();
    const { tip } = await bench.open();
    expect(await copy({ tip })).toMatchObject({
      status: 422,
      error,
      message: expect.stringContaining(reason) as unknown,
    });
    expect(created).toEqual([]);
    expect(copies()).toEqual([]);
  });

  it("作者以外・ログインしていない人・同意していない作者・形の違う要求は断る", async () => {
    const { tip } = await conflict();
    expect(await copy({})).toMatchObject({ status: 400 });
    expect(
      await copy({ tip }, { origin: "https://evil.example" })
    ).toMatchObject({ status: 403 });
    viewer.id = ALICE + 1;
    expect(await copy({ tip })).toMatchObject({ status: 404 });
    viewer.id = null;
    expect(await copy({ tip })).toMatchObject({ status: 401 });
    viewer.id = ALICE;
    env.TERMS_VERSION = "2026-12-01";
    expect(await copy({ tip })).toMatchObject({ error: "terms_required" });
    expect(created).toEqual([]);
  });
});
