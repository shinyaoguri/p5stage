/**
 * ライブの公開判定 (#1182)。
 *
 * 視聴と配信の段階を戻したときに、API・WebSocket・Durable Object のどの経路でも止まること、
 * 配信中に戻しても次の操作までは切らないこと、判定が所有権と所属の検査に置き換わらない
 * (追加の条件である) ことを、実物のハンドラ・`SketchChannel`・D1 の文で確かめる。偽物は接続だけ。
 */

import { readdirSync } from "node:fs";

import { environmentOrigins, type Environment } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_BUSY_CODE,
  editorNotice,
  liveFrameRequest,
  liveRequest,
  studioShareRequest,
} from "../src/lib/live/message";
import { AUTHOR_TAG } from "../src/lib/live/presence";
import { reactionRequest } from "../src/lib/live/reactions";
import * as phases from "../src/lib/release/stages";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  },
}));
let viewer: number | null = null;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "https://github.test", web: "" }),
  currentSession: async () =>
    viewer === null
      ? null
      : {
          user: { id: viewer, login: `u${String(viewer)}`, avatarUrl: null },
          token: "dummy",
        },
  viewerIdOf: async () => viewer,
}));
vi.mock("../src/lib/http/read-cache", () => ({
  invalidateFiles: async () => undefined,
  cachedData: (_key: string, load: () => unknown) => load(),
  together: (_key: string, load: () => unknown) => load(),
}));

/** 接続の片側。送られたものと、閉じた理由を覚える。 */
class FakeSocket {
  readyState = 1;
  readonly sent: Record<string, unknown>[] = [];
  closed: { code: number | undefined; reason: string | undefined } | null =
    null;
  tags: string[] = [];
  #attachment: unknown = null;
  accept() {}
  send(message: string) {
    this.sent.push(JSON.parse(message) as Record<string, unknown>);
  }
  close(code?: number, reason?: string) {
    if (this.readyState !== 3) this.closed = { code, reason };
    this.readyState = 3;
  }
  serializeAttachment(value: unknown) {
    this.#attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.#attachment;
  }
  /** 最後に届いた、その種類の知らせ。 */
  last(type: string) {
    return this.sent.filter((message) => message.type === type).at(-1);
  }
}

/** 最後に作られた組のサーバ側。閲覧者・作者の接続の姿はここから見る。 */
let lastServer: FakeSocket;
vi.stubGlobal(
  "WebSocketPair",
  class {
    0 = new FakeSocket();
    1 = (lastServer = new FakeSocket());
  }
);
vi.stubGlobal("WebSocketRequestResponsePair", class {});
// Node の Response は 101 を作れないので、状態だけを読めるようにする。
const NodeResponse = globalThis.Response;
vi.stubGlobal(
  "Response",
  class extends NodeResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init);
      if (init?.status === 101)
        Object.defineProperty(this, "status", { value: 101 });
    }
  }
);

const { SketchChannel } = await import("../src/lib/live/channel");

const API = new URL("../src/pages/api/sketches/", import.meta.url);
const SKETCH = "ReleaseSketch001";
const HOST = 1;
const AUTHOR = 2;
const MEMBER = 3;
const OUTSIDER = 4;
/** 作品の顔 (区切りの付いた版) と、まだ区切りの付いていない編集中の版。 */
const FACE = "a".repeat(40);
const EDITING = "b".repeat(40);
const NEXT = "c".repeat(40);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let sql: ReturnType<typeof migratedSqlite>;
let sockets: FakeSocket[];
let alarm: number | null;
let channel: InstanceType<typeof SketchChannel>;
let frames: Map<string, unknown>;

const asSocket = (socket: FakeSocket) => socket as unknown as WebSocket;

function setPhases(
  viewing: Environment,
  broadcasting: Environment,
  studio: Environment = "production"
) {
  vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
    feature === "liveViewing"
      ? viewing
      : feature === "liveBroadcasting"
        ? broadcasting
        : feature === "studioParticipation"
          ? studio
          : "production"
  );
}
const OPEN = () => setPhases("production", "production");
const BROADCAST_CLOSED = () => setPhases("production", "beta");
const VIEW_CLOSED = () => setPhases("beta", "production");
const STUDIO_CLOSED = () => setPhases("production", "production", "beta");

beforeEach(() => {
  // 提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する (#1168)。
  OPEN();
  viewer = null;
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0), (${AUTHOR}, 'author', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0), (${OUTSIDER}, 'outsider', NULL, 0, 0);
     INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       VALUES ('studio', ${HOST}, 't', '', 'token', 0, 0);
     INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('studio', ${HOST}, 'host', 1), ('studio', ${AUTHOR}, 'member', 2),
       ('studio', ${MEMBER}, 'member', 3);
     INSERT INTO studio_collections (id, studio_id, title, position, share_work, created_at, updated_at)
       VALUES ('collection', 'studio', 'c', 0, 0, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, published_revision, created_at, updated_at)
       VALUES ('${SKETCH}', ${AUTHOR}, 'gist', 't', 'public', '${EDITING}', '${FACE}', 0, ${Date.now()});
     INSERT INTO gist_revisions (gist_id, revision, created_at)
       VALUES ('gist', '${EDITING}', ${Date.now()});
     INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('collection', '${SKETCH}', ${AUTHOR}, 0, '${FACE}', 'entry');`
  );
  sockets = [];
  alarm = null;
  frames = new Map();
  const ctx = {
    id: { name: SKETCH },
    setWebSocketAutoResponse: () => undefined,
    getWebSocketAutoResponseTimestamp: () => new Date(),
    acceptWebSocket: (socket: FakeSocket, tags: string[] = []) => {
      socket.tags = tags;
      sockets.push(socket);
    },
    getWebSockets: (tag?: string) =>
      sockets.filter(
        (socket) =>
          socket.readyState === 1 &&
          (tag === undefined || socket.tags.includes(tag))
      ),
    getTags: (socket: FakeSocket) => socket.tags,
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => {
        alarm = at;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
  };
  const limiter = { limit: async () => ({ success: true }) };
  Object.assign(env, environmentOrigins("production"), {
    DB: asD1(sql),
    DEVELOPER_GITHUB_IDS: String(AUTHOR),
    CONTENT: {
      put: async (key: string, bytes: Uint8Array, options: object) => {
        frames.set(key, { size: bytes.byteLength, ...options });
      },
      get: async (key: string) => {
        const found = frames.get(key);
        return found === undefined
          ? null
          : { body: new Blob([JPEG]).stream(), ...(found as object) };
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) frames.delete(key);
      },
    },
    LIVE_FRAME_RATE_LIMITER: limiter,
    LIKE_RATE_LIMITER: limiter,
    SKETCH_CHANNEL: { idFromName: (name: string) => name, get: () => channel },
  });
  channel = new SketchChannel(
    ctx as unknown as DurableObjectState,
    env as unknown as Env
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

/** ハンドラを、その人の要求として呼ぶ。 */
async function call(
  file: string,
  method: string,
  as: number | null,
  options: {
    query?: string;
    body?: BodyInit;
    type?: string;
    params?: Record<string, string>;
    websocket?: boolean;
    userAgent?: string;
  } = {}
): Promise<Response> {
  viewer = as;
  const route = (await import(
    /* @vite-ignore */ new URL(file, API).href
  )) as Record<string, APIRoute>;
  const url = new URL(
    `/api/sketches/${SKETCH}${options.query ?? ""}`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const headers: Record<string, string> = { Origin: url.origin };
  if (options.type !== undefined) headers["Content-Type"] = options.type;
  if (options.websocket) headers.Upgrade = "websocket";
  if (options.userAgent !== undefined)
    headers["User-Agent"] = options.userAgent;
  const request = new Request(url, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  });
  const handler = route[method];
  if (handler === undefined) throw new Error(`${file} に ${method} が無い`);
  return (await handler({
    request,
    url,
    params: { id: SKETCH, ...options.params },
  } as unknown as Parameters<APIRoute>[0])) as Response;
}

/** 閲覧者として繋ぐ。返すのはサーバ側の接続。 */
async function watch(as: number | null): Promise<FakeSocket> {
  const response = await call("[id]/live.ts", "GET", as, { websocket: true });
  expect(response.status).toBe(101);
  return lastServer;
}

/** 作者のエディタとして繋ぐ。`scope` を渡せば「ライブを始める」まで送る。 */
async function attend(
  scope?: "public" | "studio",
  query = ""
): Promise<FakeSocket> {
  const response = await call("[id]/live/author.ts", "GET", AUTHOR, {
    websocket: true,
    query,
  });
  expect(response.status).toBe(101);
  const socket = lastServer;
  if (scope !== undefined) await start(socket, scope);
  return socket;
}

const start = (socket: FakeSocket, scope: "public" | "studio") =>
  channel.webSocketMessage(asSocket(socket), liveRequest(true, scope));

function flags() {
  const row = sql
    .prepare(
      "SELECT live_since IS NOT NULL AS live, studio_live_since IS NOT NULL AS studio FROM sketches"
    )
    .get() as { live: number; studio: number };
  return { live: row.live === 1, studio: row.studio === 1 };
}
const OFF = { live: false, studio: false };
const unlist = () => sql.exec("UPDATE sketches SET visibility = 'unlisted'");
const shareWork = () =>
  sql.exec("UPDATE studio_collections SET share_work = 1");

async function headFor(as: number | null): Promise<string | undefined> {
  const response = await call("[id]/head.ts", "GET", as);
  return ((await response.json()) as { revision?: string }).revision;
}

/**
 * 作品の API のすべてのハンドラと、ライブの段階との関わり。
 *
 * - `view` 視聴の段階で止まる (ライブでない作品として答えるものも含む)
 * - `broadcast` 配信の段階で止まる
 * - `none` ライブの状態を他人に見せず、始めもしない
 */
const HANDLERS: Record<string, "view" | "broadcast" | "none"> = {
  "GET live.ts": "view",
  "GET [id]/live.ts": "view",
  "GET [id]/live-frame.ts": "view",
  "GET [id].ts": "view",
  "GET [id]/head.ts": "view",
  "GET [id]/revisions/[rev].ts": "view",
  "GET [id]/revisions/index.ts": "view",
  "GET [id]/submissions.ts": "view",
  "POST [id]/fork.ts": "view",
  "PUT [id]/like.ts": "view",
  "DELETE [id]/like.ts": "view",
  "POST [id]/view.ts": "view",
  // 在席は段階によらず通し、始めてよいかだけを渡す。
  "GET [id]/live/author.ts": "broadcast",
  "PUT [id]/live/reactions.ts": "broadcast",
  "POST [id]/live-frame.ts": "broadcast",
  "GET index.ts": "none",
  "POST index.ts": "none",
  "PATCH [id].ts": "none",
  "DELETE [id].ts": "none",
  "GET [id]/archive.ts": "none",
  "GET [id]/archive/[revision].ts": "none",
  "GET [id]/archive/pending.ts": "none",
  "GET [id]/files.ts": "none",
  "PUT [id]/files.ts": "none",
  "POST [id]/runs.ts": "none",
  "POST [id]/gist-title.ts": "none",
  "GET [id]/like.ts": "none",
  "GET [id]/notes.ts": "none",
  "POST [id]/motion.ts": "none",
  "POST [id]/report.ts": "none",
  "POST [id]/seal.ts": "none",
  "PUT [id]/revisions/[rev]/note.ts": "none",
  "PUT [id]/sessions/[seq].ts": "none",
  "GET [id]/sync.ts": "none",
  "POST [id]/sync.ts": "none",
  "POST [id]/sync/copy.ts": "none",
  "POST [id]/thumbnail.ts": "none",
  "GET [id]/view.ts": "none",
};

it("作品の API はどれも、ライブの段階との関わりを決めてある", async () => {
  const actual: string[] = [];
  for (const file of readdirSync(API, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    const route = (await import(
      /* @vite-ignore */ new URL(file, API).href
    )) as Record<string, unknown>;
    for (const [name, value] of Object.entries(route))
      if (typeof value === "function") actual.push(`${name} ${file}`);
  }
  expect(actual.sort()).toEqual(Object.keys(HANDLERS).sort());
});

describe("今の段階 (どちらも一般公開)", () => {
  it("始めたライブを、未ログインの閲覧者にも配る", async () => {
    const guest = await watch(null);
    const author = await attend("public");
    expect(flags()).toEqual({ live: true, studio: false });
    expect(author.last("broadcast")).toMatchObject({ live: true, viewers: 1 });
    expect(guest.last("broadcast")).toMatchObject({ live: true });
    await channel.publish(NEXT, false);
    expect(guest.last("revision")).toMatchObject({ revision: NEXT });
    expect(author.last("release")).toBeUndefined();
    expect(await headFor(null)).toBe(EDITING);
  });
});

describe("視聴の段階を戻した要求", () => {
  beforeEach(async () => {
    await attend("public");
    VIEW_CLOSED();
  });

  it("閲覧者の接続を断り、繋ぎ直させない", async () => {
    const before = sockets.length;
    const refused = await watch(MEMBER);
    expect(refused.closed).toEqual({
      code: LIVE_BUSY_CODE,
      reason: "unavailable",
    });
    // Durable Object を起こしていない。
    expect(sockets).toHaveLength(before);
  });

  it("編集中の版を返さず、作者には今までどおり返す", async () => {
    expect(await headFor(null)).toBe(FACE);
    expect(await headFor(MEMBER)).toBe(FACE);
    expect(await headFor(AUTHOR)).toBe(EDITING);
  });

  it("作品の応答・一覧から、ライブ中であることを外す", async () => {
    const one = (await (await call("[id].ts", "GET", OUTSIDER)).json()) as {
      sketch: { liveSince: number | null };
    };
    expect(one.sketch.liveSince).toBeNull();
    const list = await call("live.ts", "GET", null);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    // 開いたままの一覧が印を外せるよう、「載せ切った空の一覧」で答える。
    expect(await list.json()).toEqual({ ids: [], complete: true });
  });

  it("ライブだから許していた操作を、ライブでない作品として扱う", async () => {
    sql.exec("UPDATE sketches SET published_revision = NULL");
    expect((await call("[id]/like.ts", "PUT", OUTSIDER)).status).toBe(409);
    OPEN();
    expect((await call("[id]/like.ts", "PUT", OUTSIDER)).status).toBe(200);
  });

  it("編集中の版は、中身を直接求めても返さない", async () => {
    Object.assign(env, {
      CONTENT: { get: async () => new Response('{"sketch.js":"draw"}') },
    });
    const read = (as: number | null) =>
      call("[id]/revisions/[rev].ts", "GET", as, { params: { rev: EDITING } });
    expect((await read(OUTSIDER)).status).toBe(404);
    expect((await read(AUTHOR)).status).toBe(200);
    OPEN();
    const shown = await read(OUTSIDER);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toBe("private, no-store");
  });

  it("版の履歴に、編集中の版を並べない", async () => {
    sql.exec(
      `INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES ('gist', '${FACE}', 1);
       UPDATE sketches SET sealed_through = 1`
    );
    const list = async () => {
      const response = await call("[id]/revisions/index.ts", "GET", OUTSIDER, {
        query: "?limit=1",
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        revisions: { revision: string }[];
      };
      return {
        shown: body.revisions.map(({ revision }) => revision),
        cache: response.headers.get("cache-control"),
      };
    };
    expect(await list()).toEqual({ shown: [FACE], cache: "private, no-store" });
    OPEN();
    expect(await list()).toEqual({
      shown: [EDITING],
      cache: "public, max-age=60",
    });
  });

  it("まだ公開された版の無い作品の閲覧を数えない", async () => {
    const counted: unknown[] = [];
    Object.assign(env, {
      GITHUB_CLIENT_SECRET: "dummy",
      SKETCH_VIEWS: { writeDataPoint: (point: unknown) => counted.push(point) },
    });
    sql.exec("UPDATE sketches SET published_revision = NULL");
    const view = () =>
      call("[id]/view.ts", "POST", OUTSIDER, { userAgent: "Mozilla/5.0" });
    await view();
    expect(counted).toHaveLength(0);
    OPEN();
    await view();
    expect(counted).toHaveLength(1);
  });

  it("派生の元に、編集中の版を渡さない", async () => {
    const gistId = "d".repeat(32);
    sql.exec(
      `UPDATE sketches SET published_revision = NULL, gist_id = '${gistId}'`
    );
    // 作者の Gist の今の版。段階が開いていれば、その先 (派生の作成) へ進む。
    const github = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) =>
        init?.method === "GET"
          ? Response.json({
              id: gistId,
              html_url: "https://github.test/gist",
              owner: { id: AUTHOR },
              history: [{ version: EDITING }],
              files: {
                "index.html": { content: "<script src=sketch.js></script>" },
                "sketch.js": { content: "function draw() {}" },
              },
            })
          : new Response(null, { status: 503 })
      );
    const code = async () => {
      const response = await call("[id]/fork.ts", "POST", OUTSIDER);
      return ((await response.json()) as { error?: string }).error;
    };
    const created = () =>
      github.mock.calls.filter(([, init]) => init?.method === "POST").length;
    expect(await code()).toBe("not_saved");
    expect(created()).toBe(0);
    OPEN();
    expect(await code()).not.toBe("not_saved");
    expect(created()).toBe(1);
  });

  it("配信の段階だけを進めても、始められない", async () => {
    sockets = [];
    sql.exec("UPDATE sketches SET live_since = NULL");
    await attend("public");
    expect(flags()).toEqual(OFF);
  });
});

it("一覧の応答は、誰にでも見せる環境でだけ共有キャッシュに載せる", async () => {
  await attend("public");
  const open = await call("live.ts", "GET", OUTSIDER);
  expect(open.headers.get("cache-control")).toContain("s-maxage");
  expect(await open.json()).toEqual({ ids: [SKETCH], complete: true });
});

describe("配信の段階だけを戻した接続", () => {
  beforeEach(BROADCAST_CLOSED);

  it("在席は続け、始める要求は断って理由を知らせる", async () => {
    const author = await attend("public");
    expect(author.closed).toBeNull();
    expect(flags()).toEqual(OFF);
    expect(author.last("release")).toEqual({
      type: "release",
      live: false,
      studio: false,
    });
    expect(author.last("broadcast")).toMatchObject({ live: false });
  });

  it("見せ合うコレクションの自動の回も始めない", async () => {
    shareWork();
    await attend();
    expect(flags()).toEqual(OFF);
  });

  it("閲覧者は今までどおり繋がる", async () => {
    expect((await watch(null)).closed).toBeNull();
  });

  it("リアクションの受付は、切るほうだけを通す", async () => {
    const put = (enabled: boolean) =>
      call("[id]/live/reactions.ts", "PUT", AUTHOR, {
        body: JSON.stringify({ enabled }),
        type: "application/json",
      });
    const refused = await put(true);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "live_unavailable" });
    expect((await put(false)).status).toBe(200);
  });
});

describe("配信中に段階を戻した版が反映されたとき", () => {
  // 休眠中の接続は反映を越えて残る (ADR 0037)。覚え書きはそのままで、段階だけが変わる。
  it.each([
    ["配信", BROADCAST_CLOSED],
    ["視聴", VIEW_CLOSED],
  ])(
    "%s を戻しても時間の突き合わせでは切らず、次の保存で終える",
    async (_label, close) => {
      const guest = await watch(null);
      const author = await attend("public");
      close();
      await channel.alarm();
      expect(flags().live).toBe(true);
      expect(guest.last("broadcast")).toMatchObject({ live: true });

      await channel.publish(NEXT, false);
      expect(flags()).toEqual(OFF);
      // その保存は閲覧者へ流さない。作者には届く。
      expect(guest.last("revision")).toBeUndefined();
      expect(author.last("revision")).toMatchObject({ revision: NEXT });
      expect(guest.last("broadcast")).toMatchObject({ live: false });
      expect(author.last("release")).toMatchObject({ live: false });
      expect(author.closed).toBeNull();
    }
  );

  it("D1 へ書けなくても、その保存を閲覧者へ流さない", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const guest = await watch(null);
    await attend("public");
    BROADCAST_CLOSED();
    const db = env.DB;
    env.DB = {
      prepare: () => {
        throw new Error("D1");
      },
    };
    alarm = null;
    await channel.publish(NEXT, false);
    expect(guest.last("revision")).toBeUndefined();
    expect(alarm).not.toBeNull();
    env.DB = db;
    await channel.alarm();
    expect(flags()).toEqual(OFF);
  });

  it("作者は自分で終えられ、続けて始めることはできない", async () => {
    const author = await attend("public");
    BROADCAST_CLOSED();
    await channel.webSocketMessage(asSocket(author), liveRequest(false));
    expect(flags()).toEqual(OFF);
    await start(author, "public");
    expect(flags()).toEqual(OFF);
    expect(author.last("release")).toMatchObject({ live: false });
  });

  it("画像だけの切り替えも操作として判定する", async () => {
    const author = await attend("public");
    BROADCAST_CLOSED();
    await channel.webSocketMessage(asSocket(author), liveFrameRequest(true));
    expect(flags()).toEqual(OFF);
  });

  it("繋ぎ直した接続は、新しい段階で判定する", async () => {
    const author = await attend("public");
    BROADCAST_CLOSED();
    author.close();
    await channel.webSocketClose(asSocket(author));
    expect(flags()).toEqual(OFF);
    await attend("public");
    expect(flags()).toEqual(OFF);
  });

  it("まだ始まっていない回を、時間の突き合わせが自動で始めない", async () => {
    await attend();
    BROADCAST_CLOSED();
    shareWork();
    await channel.alarm();
    expect(flags()).toEqual(OFF);
    // 段階が開いていれば、同じ突き合わせで始まる (上の否定が空振りでないことの確認)。
    OPEN();
    await attend();
    expect(flags()).toEqual({ live: false, studio: true });
  });

  it("公開のライブが終わった隙に、自動の回へ移らない", async () => {
    const author = await attend("public");
    shareWork();
    STUDIO_CLOSED();
    unlist();
    await channel.alarm();
    expect(flags()).toEqual(OFF);
    expect(author.closed).toBeNull();
  });

  it("閲覧者のリアクションも操作として断る", async () => {
    sql.exec("UPDATE sketches SET live_reactions = 1");
    const fan = await watch(OUTSIDER);
    const author = await attend("public");
    await channel.webSocketMessage(asSocket(fan), reactionRequest("clap"));
    expect(author.last("reaction")).toMatchObject({ kind: "clap" });
    author.sent.length = 0;
    VIEW_CLOSED();
    await channel.webSocketMessage(asSocket(fan), reactionRequest("heart"));
    expect(author.last("reaction")).toBeUndefined();
    expect(fan.closed?.code).toBe(LIVE_BUSY_CODE);
  });

  it("判定の欄が無い古い接続は、反映しただけでは切らない", async () => {
    const author = await attend("public");
    author.serializeAttachment({
      connectedAt: Date.now(),
      wantsLive: true,
      onAir: true,
    });
    await channel.publish(NEXT, false);
    expect(flags().live).toBe(true);
  });
});

describe("スタジオの所属を理由に見せるライブ", () => {
  const upload = () =>
    call("[id]/live-frame.ts", "POST", AUTHOR, {
      query: `?rev=${EDITING}`,
      body: JPEG,
      type: "image/jpeg",
    });
  const frameFor = async (as: number) =>
    (await call("[id]/live-frame.ts", "GET", as)).status;

  beforeEach(unlist);

  it("段階が開いていれば、所属者にだけ見せる", async () => {
    const member = await watch(MEMBER);
    const outsider = await watch(OUTSIDER);
    await attend("studio");
    expect(flags()).toEqual({ live: false, studio: true });
    await channel.publish(NEXT, false);
    expect(member.last("revision")).toMatchObject({ revision: NEXT });
    expect(outsider.last("revision")).toBeUndefined();
    expect(await headFor(MEMBER)).toBe(EDITING);
    expect(await headFor(OUTSIDER)).toBe(FACE);
    expect((await upload()).status).toBe(204);
    expect(await frameFor(MEMBER)).toBe(200);
    expect(await frameFor(OUTSIDER)).toBe(404);
  });

  it.each([
    ["スタジオ", STUDIO_CLOSED],
    ["視聴", VIEW_CLOSED],
  ])("%s の段階を戻すと、所属者にも見せない", async (_label, close) => {
    await attend("studio");
    expect((await upload()).status).toBe(204);
    close();
    expect(await headFor(MEMBER)).toBe(FACE);
    expect(await headFor(AUTHOR)).toBe(EDITING);
    expect(await frameFor(MEMBER)).toBe(404);
    const refused = await upload();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "live_unavailable" });
  });

  it("スタジオを閉じた間に繋いだ所属者を、所属者として扱わない", async () => {
    STUDIO_CLOSED();
    const member = await watch(MEMBER);
    expect(member.deserializeAttachment()).toMatchObject({
      member: false,
      shared: false,
    });
  });

  it("スタジオを閉じると、選んだ回も自動の回も始まらない", async () => {
    STUDIO_CLOSED();
    const author = await attend("studio");
    expect(flags()).toEqual(OFF);
    expect(author.last("release")).toEqual({
      type: "release",
      live: true,
      studio: false,
    });
    shareWork();
    await channel.alarm();
    expect(flags()).toEqual(OFF);
  });

  it("配信中にスタジオを閉じると、次の保存で終わり、画像も消える", async () => {
    const member = await watch(MEMBER);
    await attend("studio");
    await upload();
    STUDIO_CLOSED();
    await channel.alarm();
    expect(flags().studio).toBe(true);
    await channel.publish(NEXT, false);
    expect(flags()).toEqual(OFF);
    expect(member.last("revision")).toBeUndefined();
    expect(frames.size).toBe(0);
  });

  it("自動の回は、段階を戻しても作者が止められる", async () => {
    shareWork();
    const author = await attend();
    expect(flags().studio).toBe(true);
    STUDIO_CLOSED();
    await channel.webSocketMessage(asSocket(author), studioShareRequest(true));
    expect(flags()).toEqual(OFF);
  });

  it("公開作品の外へのライブは、スタジオを閉じても続く。画像だけを止める", async () => {
    sql.exec("UPDATE sketches SET visibility = 'public'");
    const guest = await watch(null);
    await attend("public");
    await upload();
    STUDIO_CLOSED();
    await channel.publish(NEXT, false);
    expect(flags()).toEqual({ live: true, studio: false });
    expect(guest.last("revision")).toMatchObject({ revision: NEXT });
    expect(await headFor(null)).toBe(EDITING);
    expect(frames.size).toBe(0);
    expect((await upload()).status).toBe(403);
  });
});

describe("判定は追加の条件", () => {
  it("段階が開いていても、他人の作品では始められない", async () => {
    for (const [as, status] of [
      [MEMBER, 404],
      [null, 401],
    ] as const)
      expect(
        (await call("[id]/live/author.ts", "GET", as, { websocket: true }))
          .status
      ).toBe(status);
  });

  it("外から来たクエリで、許可や本人を名乗れない", async () => {
    BROADCAST_CLOSED();
    const author = await attend("public", "?live=on&studioLive=on&user=1");
    expect(flags()).toEqual(OFF);
    expect(author.deserializeAttachment()).toMatchObject({ userId: AUTHOR });
  });

  it("Dev では指定した開発者にだけ見せ、指定を外れた作者は始められない", async () => {
    Object.assign(env, environmentOrigins("dev"), {
      P5STAGE_ENVIRONMENT: "dev",
      GITHUB_CLIENT_ID: "client",
      DEV_GITHUB_CLIENT_SECRET: "dummy",
      PUBLIC_STATS_ORIGIN: "",
      PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
      DEVELOPER_GITHUB_IDS: `${String(AUTHOR)}, ${String(MEMBER)}`,
    });
    await attend("public");
    expect(flags().live).toBe(true);
    expect(await headFor(MEMBER)).toBe(EDITING);
    expect(await headFor(OUTSIDER)).toBe(FACE);
    expect(await headFor(null)).toBe(FACE);
    expect((await watch(OUTSIDER)).closed?.code).toBe(LIVE_BUSY_CODE);
    expect((await watch(MEMBER)).closed).toBeNull();
    const list = await call("live.ts", "GET", MEMBER);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(await list.json()).toEqual({ ids: [SKETCH], complete: true });

    env.DEVELOPER_GITHUB_IDS = String(MEMBER);
    await channel.publish(NEXT, false);
    expect(flags()).toEqual(OFF);
  });
});

/**
 * Beta の Worker から、本番の Worker の Durable Object に繋ぐ (ADR 1214)。DO の中だけを本番の設定に
 * 戻し、`production` を渡せば、段階の表も Beta より古い版に替える。
 */
async function fromBeta<T>(
  run: () => Promise<T>,
  production: () => void = () => undefined
): Promise<T> {
  const original = { ...env };
  const enter = (values: Record<string, unknown>) => {
    for (const key of Object.keys(env)) delete env[key];
    Object.assign(env, values);
  };
  const beta = {
    ...original,
    ...environmentOrigins("beta"),
    P5STAGE_ENVIRONMENT: "beta",
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "dummy",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          enter(original);
          production();
          try {
            return await channel.fetch(request);
          } finally {
            enter(beta);
          }
        },
      }),
    },
  };
  enter(beta);
  try {
    return await run();
  } finally {
    enter(original);
  }
}

describe("Beta の接続を受ける本番の Durable Object (ADR 1214)", () => {
  /** ライブを Beta だけに提供する段階。 */
  const BETA_ONLY = () => setPhases("beta", "beta");
  beforeEach(BETA_ONLY);

  it("Beta だけのライブを断らず、本番の接続と閲覧者には開かない", async () => {
    const fan = await fromBeta(() => watch(OUTSIDER));
    const author = await fromBeta(() => attend());
    await start(author, "public");
    expect(flags().live).toBe(true);
    await channel.publish(NEXT, false);
    expect(flags().live).toBe(true);
    expect(fan.last("revision")).toMatchObject({ revision: NEXT });
    expect(await fromBeta(() => headFor(OUTSIDER))).toBe(EDITING);
    expect(await headFor(OUTSIDER)).toBe(FACE);
    expect((await watch(OUTSIDER)).closed?.code).toBe(LIVE_BUSY_CODE);

    author.close();
    await channel.webSocketClose(asSocket(author));
    await attend("public");
    expect(flags()).toEqual(OFF);
  });

  it("本番の版の段階の表が Beta より古くても、Beta の判定に従う", async () => {
    sql.exec("UPDATE sketches SET live_reactions = 1");
    const older = () => setPhases("dev", "dev");
    const fan = await fromBeta(() => watch(OUTSIDER), older);
    BETA_ONLY();
    const author = await fromBeta(() => attend(), older);
    await start(author, "public");
    await channel.publish(NEXT, false);
    expect(flags().live).toBe(true);
    await channel.webSocketMessage(asSocket(fan), reactionRequest("clap"));
    expect(author.last("reaction")).toMatchObject({ kind: "clap" });
    expect(fan.closed).toBeNull();
  });

  it("Beta が提供していなければ始めず、繋ぎ直した接続は Beta の新しい段階に従う", async () => {
    const author = await fromBeta(() => attend());
    await start(author, "public");
    setPhases("beta", "dev");
    // 繋いだままの接続には、繋ぎ直すまで効かない (Beta の配信は本番の DO を起こし直さない)。
    await channel.publish(NEXT, false);
    expect(flags().live).toBe(true);
    author.close();
    await channel.webSocketClose(asSocket(author));
    const again = await fromBeta(() => attend());
    await start(again, "public");
    expect(flags()).toEqual(OFF);
  });

  it("外から来たクエリで、別の環境を名乗れない", async () => {
    const author = await attend(
      "public",
      "?environment=beta&live=on&studioLive=on"
    );
    expect(flags()).toEqual(OFF);
    expect(author.deserializeAttachment()).toMatchObject({
      environment: "production",
    });
  });

  it("環境名の無い接続 (前の版の Worker から) は、今までどおり判定する", async () => {
    const author = await fromBeta(() => attend());
    const older = author.deserializeAttachment() as Record<string, unknown>;
    delete older.environment;
    author.serializeAttachment(older);
    await start(author, "public");
    expect(flags()).toEqual(OFF);
  });
});

it("閲覧の集計先を持たない Beta では、書かずに受け付ける", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await fromBeta(() =>
    call("[id]/view.ts", "POST", OUTSIDER, { userAgent: "Mozilla/5.0" })
  );
  expect(response.status).toBe(204);
  expect(error).not.toHaveBeenCalled();
});

it("作者の接続にだけ作者の印が付く", async () => {
  expect((await watch(MEMBER)).tags).toEqual([]);
  expect((await attend()).tags).toEqual([AUTHOR_TAG]);
});

describe("作者が離れた後に届いた保存 (#913)", () => {
  const face = () =>
    sql.prepare("SELECT published_revision AS face FROM sketches").get()?.face;
  /** 離れる間際に送った版が、作者の接続が切れた後に着く。 */
  const saveNext = async () => {
    sql.exec(
      `INSERT INTO gist_revisions (gist_id, revision, created_at)
         VALUES ('gist', '${NEXT}', ${Date.now()});
       UPDATE sketches SET current_revision = '${NEXT}'`
    );
    await channel.publish(NEXT, false);
  };

  it("起きて区切り直し、作者以外にも出す", async () => {
    OPEN();
    const guest = await watch(null);
    const author = await attend();
    author.close();
    await channel.webSocketClose(asSocket(author));
    expect(face()).toBe(EDITING);
    expect(alarm).toBeNull();

    await saveNext();
    expect(guest.last("revision")).toMatchObject({ revision: EDITING });
    expect(alarm).not.toBeNull();
    await channel.alarm();
    expect(face()).toBe(NEXT);
    expect(guest.last("revision")).toMatchObject({ revision: NEXT });
  });

  it("その間に作者が繋ぎ直していれば、編集の途中として伏せたままにする", async () => {
    OPEN();
    await saveNext();
    await attend();
    await channel.alarm();
    expect(face()).toBe(FACE);
  });
});

describe("作者本人の Cast の窓 (#1422 / ADR 0119 決定 7)", () => {
  const FOLLOW = "../cast/works/[id]/follow.ts";
  const follow = async (as: number | null) =>
    (await call(FOLLOW, "GET", as, { websocket: true })).status;
  const own = async () => {
    expect(await follow(AUTHOR)).toBe(101);
    return lastServer;
  };

  it("限定公開でもライブを始めずに、つないだ時の版と、編集の途中の保存が届く", async () => {
    OPEN();
    unlist();
    const guest = await watch(null);
    const cast = await own();
    expect(cast.last("revision")).toMatchObject({ revision: EDITING });
    await channel.publish(NEXT, false);
    expect(cast.last("revision")).toMatchObject({ revision: NEXT });
    expect(guest.last("revision")).toBeUndefined();
    expect(flags()).toEqual(OFF);
  });

  it("作者でない人は、公開中の作品でもつなげない", async () => {
    OPEN();
    expect(await follow(null)).toBe(401);
    expect(await follow(OUTSIDER)).toBe(403);
    unlist();
    expect(await follow(OUTSIDER)).toBe(404);
    expect(sockets).toHaveLength(0);
  });

  it("Beta から、まだ知らない版の本番につなぐときは、閲覧者として数えさせずに閉じる", async () => {
    OPEN();
    vi.spyOn(channel, "acceptsOwnWindows").mockImplementation(() => {
      throw new TypeError(
        'The RPC receiver does not implement the method "acceptsOwnWindows".'
      );
    });
    const refused = await own();
    expect(refused.closed).toEqual({
      code: LIVE_BUSY_CODE,
      reason: "unavailable",
    });
    expect(sockets).toHaveLength(0);
  });

  it("閲覧者に数えず、ライブ中の知らせとリアクションも届けない", async () => {
    OPEN();
    sql.exec("UPDATE sketches SET live_reactions = 1");
    const cast = await own();
    const author = await attend("public");
    const fan = await watch(OUTSIDER);
    expect(author.last("broadcast")).toMatchObject({ live: true, viewers: 1 });
    await channel.webSocketMessage(asSocket(fan), reactionRequest("clap"));
    expect(author.last("reaction")).toBeDefined();
    cast.close();
    const notices = author.sent.length;
    await channel.webSocketClose(asSocket(cast));
    expect(author.sent.slice(notices)).toEqual([{ type: "follow", on: false }]);
    expect(new Set(cast.sent.map(({ type }) => type))).toEqual(
      new Set(["revision", "editor"])
    );
  });

  it("エディタのタブがどれも隠れたときだけ、隠れたと伝える (#873)", async () => {
    OPEN();
    const first = await attend();
    // Cast が無い間は尋ねない。
    expect(first.last("follow")).toBeUndefined();
    const cast = await own();
    const guest = await watch(null);
    const hidden = () => cast.last("editor")?.hidden;
    const tell = (socket: FakeSocket, value: boolean) =>
      channel.webSocketMessage(asSocket(socket), editorNotice(value));
    expect(first.last("follow")).toEqual({ type: "follow", on: true });
    expect(hidden()).toBe(false);

    await tell(first, true);
    expect(hidden()).toBe(true);
    // 2 枚目のタブは、答えるまで見えているものとして扱う。
    const second = await attend();
    expect(second.last("follow")).toEqual({ type: "follow", on: true });
    expect(hidden()).toBe(false);
    await tell(second, true);
    expect(hidden()).toBe(true);
    await tell(second, false);
    expect(hidden()).toBe(false);
    second.close();
    await channel.webSocketClose(asSocket(second));
    expect(hidden()).toBe(true);
    // 閉じたなら、隠れているとは言わない。
    first.close();
    await channel.webSocketClose(asSocket(first));
    expect(hidden()).toBe(false);
    expect(guest.last("editor")).toBeUndefined();
  });

  it("作者の在席に数えない。エディタを離れれば編集の回が区切られる", async () => {
    OPEN();
    await own();
    const author = await attend();
    expect(alarm).not.toBeNull();
    author.close();
    await channel.webSocketClose(asSocket(author));
    expect(
      sql.prepare("SELECT published_revision AS face FROM sketches").get()?.face
    ).toBe(EDITING);
    expect(alarm).toBeNull();
  });
});
