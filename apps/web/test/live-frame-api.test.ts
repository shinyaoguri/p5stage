/**
 * 作業中だけの画像 (#919 / ADR 0144) を、実際の API・Durable Object・D1 を通して確かめる。
 *
 * - 権限の表: 作者・主催・メンバー・主催だけのコレクション・非所属・未ログイン・凍結・終わった回
 * - 作者が止めたら (画像だけ / この回ごと) すぐ消え、その後に届いた画像は置かない
 * - 書いている最中に止めても、消した後に残らない
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、R2 は書き込みを止められる偽物。
 * Durable Object は実物のクラスを、接続だけ偽物にして動かす。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { liveFrameRequest, studioShareRequest } from "../src/lib/live/message";
import { AUTHOR_TAG } from "../src/lib/live/presence";

const env: Record<string, unknown> = {};
vi.mock("cloudflare:workers", () => ({
  env,
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  },
}));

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

vi.stubGlobal(
  "WebSocketRequestResponsePair",
  class {
    readonly kind = "pair";
  }
);

const { SketchChannel } = await import("../src/lib/live/channel");
const { GET, POST } = await import("../src/pages/api/sketches/[id]/live-frame");
const { purgeSketchContent } = await import("../src/lib/sketches/purge");

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const ORIGIN = "https://p5stage.test";
const STUDIO = "studio-frame-001";
const SKETCH = "FrameSketch00001";
const KEY = `live-frames/${SKETCH}`;
const REV = "a".repeat(40);
const HOST = 1;
const AUTHOR = 2;
const MEMBER = 3;
const OUTSIDER = 4;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let sqlite: DatabaseSync;

function asD1(): D1Database {
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    run: () => {
      const result = sqlite.prepare(sql).run(...args);
      return Promise.resolve({ meta: { changes: Number(result.changes) } });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

/** 書いた順に覚える R2。`holdPut` で書き込みを途中で止められる。 */
class FakeBucket {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; customMetadata: Record<string, string> }
  >();
  holdPut: Promise<void> = Promise.resolve();
  failDelete = false;

  async put(
    key: string,
    bytes: Uint8Array,
    options: { customMetadata: Record<string, string> }
  ) {
    await this.holdPut;
    this.objects.set(key, { bytes, customMetadata: options.customMetadata });
    return null;
  }
  get(key: string) {
    const found = this.objects.get(key);
    if (found === undefined) return Promise.resolve(null);
    return Promise.resolve({
      body: new Blob([new Uint8Array(found.bytes)]).stream(),
      size: found.bytes.byteLength,
      customMetadata: found.customMetadata,
    });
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

/** 作者のタブの接続。 */
class FakeSocket {
  readyState = 1;
  #attachment: unknown = { connectedAt: Date.now() };
  send() {}
  close() {
    this.readyState = 3;
  }
  serializeAttachment(value: unknown) {
    this.#attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.#attachment;
  }
}

let bucket: FakeBucket;
let sockets: FakeSocket[];
let alarm: number | null;
let channel: InstanceType<typeof SketchChannel>;

const asSocket = (socket: FakeSocket) => socket as unknown as WebSocket;

beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0), (${AUTHOR}, 'author', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0), (${OUTSIDER}, 'outsider', NULL, 0, 0);
     INSERT INTO studios (id, owner_id, title, description, invite_token, created_at, updated_at)
       VALUES ('${STUDIO}', ${HOST}, 't', '', 'token', 0, 0);
     INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1), ('${STUDIO}', ${AUTHOR}, 'member', 2),
       ('${STUDIO}', ${MEMBER}, 'member', 3);
     INSERT INTO studio_collections (id, studio_id, title, position, share_work, created_at, updated_at)
       VALUES ('collection', '${STUDIO}', 'c', 0, 1, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${SKETCH}', ${AUTHOR}, 'gist', 't', 'public', '${REV}', 0, 0);
     INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('collection', '${SKETCH}', ${AUTHOR}, 0, '${REV}', 'entry');`
  );
  bucket = new FakeBucket();
  sockets = [];
  alarm = null;
  const ctx = {
    id: { name: SKETCH },
    setWebSocketAutoResponse: () => {},
    getWebSocketAutoResponseTimestamp: () => null,
    getWebSockets: () => sockets.filter((socket) => socket.readyState !== 3),
    getTags: () => [AUTHOR_TAG],
    storage: {
      getAlarm: () => Promise.resolve(alarm),
      setAlarm: (at: number) => {
        alarm = at;
        return Promise.resolve();
      },
      deleteAlarm: () => {
        alarm = null;
        return Promise.resolve();
      },
    },
  };
  Object.assign(env, {
    DB: asD1(),
    CONTENT: bucket,
    LIVE_FRAME_RATE_LIMITER: {
      limit: () => Promise.resolve({ success: true }),
    },
    SKETCH_CHANNEL: { idFromName: (name: string) => name, get: () => channel },
  });
  channel = new SketchChannel(
    ctx as unknown as DurableObjectState,
    env as unknown as Env
  );
  await openTab();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 作者がタブを開く。見せ合うコレクションに出してあるので、自動の回が立つ。 */
async function openTab(): Promise<FakeSocket> {
  const socket = new FakeSocket();
  sockets.push(socket);
  await channel.reconcile();
  return socket;
}

async function closeTab(socket: FakeSocket): Promise<void> {
  socket.close();
  await channel.webSocketClose(asSocket(socket));
}

type Context = Parameters<typeof GET>[0];

function call(
  handler: typeof GET,
  request: Request,
  as: number | null,
  id = SKETCH
): Promise<Response> {
  viewer = as;
  const context = { request, params: { id }, url: new URL(request.url) };
  return Promise.resolve(
    handler(context as unknown as Context)
  ) as Promise<Response>;
}

const path = `${ORIGIN}/api/sketches/${SKETCH}/live-frame`;

function upload(
  options: {
    as?: number | null;
    rev?: string;
    body?: Uint8Array<ArrayBuffer>;
    type?: string;
    origin?: string;
  } = {}
): Promise<Response> {
  return call(
    POST,
    new Request(`${path}?rev=${options.rev ?? REV}`, {
      method: "POST",
      headers: {
        "Content-Type": options.type ?? "image/jpeg",
        Origin: options.origin ?? ORIGIN,
      },
      body: options.body ?? JPEG,
    }),
    options.as === undefined ? AUTHOR : options.as
  );
}

const view = (as: number | null) => call(GET, new Request(path), as);
const statusFor = async (as: number | null) => (await view(as)).status;

describe("配る相手 (GET)", () => {
  it("結び付いた所属者と作者にだけ、キャッシュに残さない形で返す", async () => {
    expect((await upload()).status).toBe(204);
    for (const member of [HOST, MEMBER, AUTHOR]) {
      const response = await view(member);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Content-Type")).toBe("image/jpeg");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe(
        "same-origin"
      );
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG);
    }
    expect(await statusFor(OUTSIDER)).toBe(404);
    expect(await statusFor(null)).toBe(401);
  });

  it("公開のライブでも、画像は所属者だけ", async () => {
    sqlite.exec(
      `UPDATE sketches SET live_since = 5, studio_live_since = NULL, studio_live_auto = 0`
    );
    sockets[0]?.serializeAttachment({ connectedAt: Date.now(), onAir: true });
    expect((await upload()).status).toBe(204);
    expect(await statusFor(MEMBER)).toBe(200);
    expect(await statusFor(OUTSIDER)).toBe(404);
  });

  it.each([
    [
      "所属を外れた",
      `DELETE FROM studio_members WHERE user_id = ${MEMBER}`,
      404,
    ],
    [
      "主催だけのコレクションになった",
      `UPDATE studio_collections SET hosts_only = 1`,
      404,
    ],
    ["準備中へ戻した", `UPDATE studio_collections SET draft = 1`, 404],
    ["見せ合うのをやめた", `UPDATE studio_collections SET share_work = 0`, 404],
    ["取り下げた", `DELETE FROM studio_entries`, 404],
    ["凍結した", `UPDATE sketches SET gist_deleted_at = 1`, 404],
    ["削除した", `UPDATE sketches SET deleted_at = 1`, 404],
    ["運営が止めた", `UPDATE sketches SET moderation_hold = 'hidden'`, 404],
    ["回が終わった", `UPDATE sketches SET studio_live_since = NULL`, 404],
    ["別の回になった", `UPDATE sketches SET studio_live_since = 9`, 404],
    ["関係のない変更", `UPDATE sketches SET title = 'new'`, 200],
  ])("置いた後に %s", async (_label, change, expected) => {
    expect((await upload()).status).toBe(204);
    expect(await statusFor(MEMBER)).toBe(200);
    sqlite.exec(change);
    expect(await statusFor(MEMBER)).toBe(expected);
  });

  it("期限を過ぎたら、置き場に残っていても返さない", async () => {
    await upload();
    const stored = bucket.objects.get(KEY);
    if (stored === undefined) throw new Error("置けていません");
    stored.customMetadata.expiresAt = String(Date.now() - 1);
    expect(await statusFor(MEMBER)).toBe(404);
  });
});

describe("受け取り (POST)", () => {
  it.each([
    ["他人の作品", { as: MEMBER }, 404],
    ["未ログイン", { as: null }, 401],
    ["別のサイトから", { origin: "https://evil.test" }, 403],
    ["古い版", { rev: "b".repeat(40) }, 409],
    ["形式の名乗りが違う", { type: "image/png" }, 415],
    ["中身が JPEG でない", { body: new Uint8Array([1, 2, 3]) }, 400],
    ["空", { body: new Uint8Array(0) }, 400],
    ["大きすぎる", { body: new Uint8Array(256 * 1024 + 1).fill(255) }, 413],
  ])("%s は置かない", async (_label, options, status) => {
    expect((await upload(options)).status).toBe(status);
    expect(bucket.objects.size).toBe(0);
  });

  it("上限を超えたら 429 で断る", async () => {
    Object.assign(env, {
      LIVE_FRAME_RATE_LIMITER: {
        limit: () => Promise.resolve({ success: false }),
      },
    });
    expect((await upload()).status).toBe(429);
    expect(bucket.objects.size).toBe(0);
  });

  it("作品ごとに 1 枚だけを上書きで持つ", async () => {
    await upload();
    await upload({ body: new Uint8Array([0xff, 0xd8, 0xff, 9]) });
    expect([...bucket.objects.keys()]).toEqual([KEY]);
    expect(bucket.objects.get(KEY)?.bytes).toHaveLength(4);
  });
});

describe("消える", () => {
  it("作者が画像だけを止めるとすぐ消え、止めている間は置かない。作業中は続く", async () => {
    await upload();
    const tab = asSocket(sockets[0]!);
    await channel.webSocketMessage(tab, liveFrameRequest(true));
    expect(bucket.objects.size).toBe(0);
    expect((await upload()).status).toBe(409);
    expect(
      sqlite.prepare("SELECT studio_live_since AS at FROM sketches").get()
    ).not.toEqual({ at: null });

    await channel.webSocketMessage(tab, liveFrameRequest(false));
    expect((await upload()).status).toBe(204);
  });

  it("別のタブが止めていれば、開き直したタブからも置けない", async () => {
    const second = await openTab();
    await channel.webSocketMessage(asSocket(second), liveFrameRequest(true));
    expect((await upload()).status).toBe(409);
    await closeTab(second);
    expect((await upload()).status).toBe(204);
  });

  it("「この回はスタジオに見せない」でも消える", async () => {
    await upload();
    await channel.webSocketMessage(
      asSocket(sockets[0]!),
      studioShareRequest(true)
    );
    expect(bucket.objects.size).toBe(0);
    expect((await upload()).status).toBe(409);
  });

  it("書いている最中に止めても、後から残らない", async () => {
    let release = () => {};
    bucket.holdPut = new Promise((resolve) => {
      release = resolve;
    });
    const sending = upload();
    // API の確認が済み、書き込みが始まるまで進める。
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stopping = channel.webSocketMessage(
      asSocket(sockets[0]!),
      liveFrameRequest(true)
    );
    release();
    await Promise.all([sending, stopping]);
    expect(bucket.objects.size).toBe(0);
  });

  it("最後のタブを閉じると消え、ほかのタブが残っていれば消えない", async () => {
    const second = await openTab();
    await upload();
    await closeTab(second);
    expect(bucket.objects.has(KEY)).toBe(true);
    await closeTab(sockets[0]!);
    expect(bucket.objects.size).toBe(0);
    expect(alarm).toBeNull();
  });

  it("消せなければ起き直して消す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await upload();
    alarm = null;
    bucket.failDelete = true;
    await closeTab(sockets[0]!);
    expect(bucket.objects.has(KEY)).toBe(true);
    expect(alarm).not.toBeNull();
    // 残っていても、回が終わっているので配らない。
    expect(await statusFor(MEMBER)).toBe(404);

    bucket.failDelete = false;
    alarm = null; // 鳴った分は消えている。
    await channel.alarm();
    expect(bucket.objects.size).toBe(0);
    expect(alarm).toBeNull();
  });

  it("作品の削除で消える", async () => {
    await upload();
    await purgeSketchContent(SKETCH, null);
    expect(bucket.objects.size).toBe(0);
  });
});
