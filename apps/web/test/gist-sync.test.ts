/**
 * 未同期の版の控えと、作者ごとの同期 (#982 / ADR 0153)。
 *
 * 本物の `GistSyncQueue` (DO) を、偽のストレージと偽の時計の上で動かす。D1 は実際の
 * マイグレーションを当てた SQLite、GitHub は偽の fetch の裏の実際の `git receive-pack`。
 * 偽物は R2 (キーと中身の Map) と DO のストレージだけ。約束は次のとおり。
 *
 * - 受け取った版は、欠けも重なりも順序の逆転もなく Gist に届く (応答を失っても、送っている
 *   間に版が増えても)
 * - Gist が外で進んだら上書きせずに止め、ほかの作品は送り続ける
 * - 間隔は作者ごとに 1 分。急ぎは待たないが、GitHub の待機指示は急ぎでも守る
 * - トークンはその作者の有効なセッションからだけ取る
 * - 中身が欠けた・SHA が合わない版は送らない
 * - 片付けは未同期の版を消さず、作品の削除は控えも消す
 */

import type { DatabaseSync } from "node:sqlite";

import { environmentOrigins } from "@p5stage/shared";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gitObject } from "../src/lib/github/git-objects";
import { deriveTokenKey } from "../src/lib/session/crypto";
import {
  createSession,
  deleteSession,
  readUserToken,
} from "../src/lib/session/store";
import {
  appendToOutbox,
  buildRevisionCommit,
  listStalledAuthors,
  markUrgent,
  readOutbox,
  readSyncState,
  readSyncStatus,
  startSync,
  stopSync,
  type AppendResult,
  type OutboxExtras,
} from "../src/lib/sketches/gist-outbox";
import { gistScope } from "../src/lib/sketches/gist-binding";
import {
  GistSyncQueue,
  wakeGistSync,
} from "../src/lib/sketches/gist-sync-queue";
import {
  MAX_SYNC_REVISIONS,
  RETRY_BASE_MS,
  signedOutAfter,
  SYNC_INTERVAL_MS,
  type SyncOutcome,
} from "../src/lib/sketches/gist-sync";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import { putRevision, revisionKey } from "../src/lib/sketches/revision-store";
import { REVISION_RETENTION } from "../src/lib/sketches/revision-view";
import { deleteSketch } from "../src/lib/sketches/store";

import { FakeGist, git } from "./helpers/fake-gist";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

vi.mock("cloudflare:workers", () => ({
  env: {
    PUBLIC_WEB_ORIGIN: "http://localhost:4321",
    GITHUB_TEST_ORIGIN: "http://127.0.0.1:9",
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "secret",
  },
  waitUntil: () => undefined,
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  },
}));

const ALICE = 7;
const BOB = 8;
const START = Date.UTC(2026, 11, 17, 1, 0, 0);
const GIST_A = "aaaaaaaaaaaaaaaaaaaa";
const GIST_B = "bbbbbbbbbbbbbbbbbbbb";
const NO_EXTRAS: OutboxExtras = { files: {}, kept: {} };

let sqlite: DatabaseSync;
let db: D1Database;
let objects: Map<string, string>;
let bucket: R2Bucket;
let gists: Map<string, FakeGist>;
let queues: Map<number, { queue: GistSyncQueue; alarm: number | null }>;
/** 無い Gist を REST で読んだとき (`confirmGistGone` の確かめ直し) の応答。 */
let restStatus: number;
/** REST で読んだパス。 */
let restRequests: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  const insert = sqlite.prepare(
    "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)"
  );
  insert.run(ALICE, "alice");
  insert.run(BOB, "bob");
  objects = new Map();
  bucket = {
    put: async (key: string, value: string) => void objects.set(key, value),
    get: async (key: string) => {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
    delete: async (keys: string[]) => {
      for (const key of keys) objects.delete(key);
    },
  } as unknown as R2Bucket;
  gists = new Map();
  queues = new Map();
  restStatus = 404;
  restRequests = [];
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(String(input));
    const rest = /^\/gists\/([0-9a-z]+)/.exec(url.pathname)?.[1];
    if (rest !== undefined) {
      restRequests.push(url.pathname);
      return (
        gists.get(rest)?.rest(url, ALICE, init) ??
        new Response("{}", { status: restStatus })
      );
    }
    const id = /^\/([0-9a-z]+)\.git\//.exec(url.pathname)?.[1] ?? "";
    const gist = gists.get(id);
    return gist === undefined
      ? new Response("not found", { status: 404 })
      : gist.fetcher(input, init);
  }) as typeof fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 本物の DO を、偽のストレージの上に作る。 */
function queueOf(userId: number) {
  const known = queues.get(userId);
  if (known !== undefined) return known;
  const values = new Map<string, unknown>();
  const entry: { queue: GistSyncQueue; alarm: number | null } = {
    queue: null as unknown as GistSyncQueue,
    alarm: null,
  };
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => void values.set(key, value),
    getAlarm: async () => entry.alarm,
    setAlarm: async (at: number) => {
      entry.alarm = at;
    },
  };
  entry.queue = new GistSyncQueue(
    { storage } as unknown as DurableObjectState,
    { DB: db, CONTENT: bucket } as unknown as Env
  );
  queues.set(userId, entry);
  return entry;
}

const wake = (userId = ALICE, urgent = false) =>
  queueOf(userId).queue.wake(userId, urgent);

/** 時計を `to` まで進め、途中で鳴る alarm を順に鳴らす。鳴らした回数を返す。 */
async function runUntil(to: number): Promise<number> {
  for (let fired = 0; ; fired += 1) {
    const next = [...queues.values()]
      .filter((q) => q.alarm !== null && q.alarm <= to)
      .sort((a, b) => a.alarm! - b.alarm!)[0];
    if (next === undefined) {
      vi.setSystemTime(Math.max(to, Date.now()));
      return fired;
    }
    if (fired > 1000) throw new Error("alarm が止まらない");
    vi.setSystemTime(Math.max(next.alarm!, Date.now()));
    next.alarm = null;
    await next.queue.alarm();
  }
}

async function login(
  userId = ALICE,
  token = `token-${userId}`,
  secret = "secret"
) {
  return createSession(
    db,
    await deriveTokenKey(secret),
    { id: userId, login: userId === ALICE ? "alice" : "bob", avatarUrl: null },
    token,
    Date.now()
  );
}

/** 偽の Gist と、それに対応する作品・同期の状態を作る。 */
async function sketchWithGist(id = GIST_A, userId = ALICE): Promise<FakeGist> {
  const gist = new FakeGist(id);
  gists.set(id, gist);
  sqlite
    .prepare(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, created_at, updated_at)
       VALUES (?, ?, '作品', 'unlisted', ?, 0, 0)`
    )
    .run(`sk-${id.slice(0, 10)}`, userId, id);
  expect(await startSync(db, id, userId, gist.tip(), Date.now())).toBe(true);
  return gist;
}

const sketchFiles = (n: number) => ({
  "index.html": "<!doctype html>\n",
  "sketch.js": `const sample = ${n}; // 第 ${n} 版\n`,
});

/** 版を 1 つ受け取る (段 2 で保存の経路がすること)。版の ID を返す。 */
async function accept(
  gistId: string,
  parent: string,
  files: Record<string, string>,
  options: {
    userId?: number;
    urgent?: boolean;
    extras?: OutboxExtras;
  } = {}
): Promise<{ revision: string; result: AppendResult }> {
  const userId = options.userId ?? ALICE;
  const entry = {
    parent,
    authorLogin: "alice",
    committedAt: Date.now(),
    extras: options.extras ?? NO_EXTRAS,
  };
  const { sha } = await buildRevisionCommit(userId, files, entry);
  await putRevision(bucket, gistId, sha, files);
  const result = await appendToOutbox(
    db,
    gistId,
    userId,
    [{ revision: sha, ...entry }],
    options.urgent ?? false
  );
  return { revision: sha, result };
}

async function acceptMany(
  gistId: string,
  parent: string,
  count: number,
  from = 1
): Promise<string[]> {
  const revisions: string[] = [];
  let tip = parent;
  for (let i = from; i < from + count; i += 1) {
    const { revision, result } = await accept(gistId, tip, sketchFiles(i));
    expect(result).toBe("added");
    revisions.push(revision);
    tip = revision;
  }
  return revisions;
}

const outboxCount = (gistId = GIST_A) =>
  Number(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM gist_outbox WHERE gist_id = ?")
        .get(gistId) as { n: number }
    ).n
  );

/** Gist の履歴が、初期版の上に `revisions` が順に並んだものと一致する。 */
function expectHistory(gist: FakeGist, base: string, revisions: string[]) {
  git(gist.bare, ["fsck", "--strict", "--no-dangling"]);
  expect(gist.history()).toEqual([...revisions].reverse().concat(base));
}

describe("控えへの受け取り", () => {
  it("同じ版の上で 2 つのタブが保存したら、片方だけが入る", async () => {
    const gist = await sketchWithGist();
    const base = gist.tip();
    const results = await Promise.all([
      accept(GIST_A, base, sketchFiles(1)),
      accept(GIST_A, base, sketchFiles(2)),
    ]);
    expect(results.map((r) => r.result).sort()).toEqual(["added", "conflict"]);

    // 控えの途中の版の上でも同じ。
    const first = results.find((r) => r.result === "added")!.revision;
    const second = await accept(GIST_A, first, sketchFiles(3));
    expect(second.result).toBe("added");
    expect((await accept(GIST_A, first, sketchFiles(4))).result).toBe(
      "conflict"
    );
    expect(outboxCount()).toBe(2);
  });

  it("受け取り済みの版の再送は重ねず、届いた後でも成功として扱う", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const first = await accept(GIST_A, base, sketchFiles(1));
    expect(await accept(GIST_A, base, sketchFiles(1))).toEqual({
      revision: first.revision,
      result: "duplicate",
    });
    await wake();
    await runUntil(START);
    expect(outboxCount()).toBe(0);
    vi.setSystemTime(START);
    expect((await accept(GIST_A, base, sketchFiles(1))).result).toBe(
      "duplicate"
    );
  });

  it("知らない親・始めていない Gist・別の作者の版は受け取らない", async () => {
    const gist = await sketchWithGist();
    const base = gist.tip();
    expect((await accept(GIST_A, "f".repeat(40), sketchFiles(1))).result).toBe(
      "conflict"
    );
    expect((await accept(GIST_B, base, sketchFiles(1))).result).toBe(
      "conflict"
    );
    expect(
      (await accept(GIST_A, base, sketchFiles(1), { userId: BOB })).result
    ).toBe("conflict");
  });

  it("控えに版が残っている間は、同期を別の先端から始め直さない", async () => {
    const gist = await sketchWithGist();
    const base = gist.tip();
    await acceptMany(GIST_A, base, 1);
    const other = "e".repeat(40);
    expect(await startSync(db, GIST_A, ALICE, other, START)).toBe(false);
    expect((await readSyncState(db, GIST_A))?.syncedRevision).toBe(base);
    expect(await startSync(db, GIST_A, BOB, other, START)).toBe(false);
  });
});

describe("Gist への同期", () => {
  it("Dev の再認証と同期は Dev の資格情報と作品だけを使う", async () => {
    const scope = "dev";
    const values = env as unknown as Record<string, unknown>;
    const original = { ...values };
    const secret = scope + "-secret";
    try {
      delete values.GITHUB_CLIENT_SECRET;
      Object.assign(values, environmentOrigins(scope), {
        P5STAGE_ENVIRONMENT: scope,
        PUBLIC_STATS_ORIGIN: "",
        PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
        DEV_GITHUB_CLIENT_SECRET: secret,
      });
      await login(ALICE, scope + "-expired", secret);
      const current = await sketchWithGist();
      const other = await sketchWithGist(GIST_B);
      sqlite
        .prepare(
          "UPDATE sketches SET gist_environment=CASE WHEN gist_id=? THEN ? ELSE 'production' END"
        )
        .run(GIST_A, scope);
      const base = current.tip();
      const otherBase = other.tip();
      const revisions = await acceptMany(GIST_A, base, 1);
      await acceptMany(GIST_B, otherBase, 1);
      current.override = () => new Response("", { status: 401 });
      await wake();
      await runUntil(START + SYNC_INTERVAL_MS);
      expect(current.requests).toHaveLength(1);
      current.override = null;
      await login(ALICE, scope + "-fresh", secret);
      await wake();
      await runUntil(Date.now() + 10 * SYNC_INTERVAL_MS);
      expectHistory(current, base, revisions);
      expect(new Set(current.requests.map((r) => r.authorization))).toEqual(
        new Set(
          ["expired", "fresh"].map(
            (suffix) =>
              "Basic " + btoa("x-access-token:" + scope + "-" + suffix)
          )
        )
      );
      expect((await readSyncState(db, GIST_B))?.stopped).toBe("mismatch");
      await deleteSketch(db, "sk-" + GIST_A.slice(0, 10), ALICE, Date.now());
      expect(other.requests).toHaveLength(0);
      expect(other.tip()).toBe(otherBase);
    } finally {
      for (const key of Object.keys(values))
        if (!(key in original)) delete values[key];
      Object.assign(values, original);
    }
  });

  it("Beta と本番の両方から保存しても、同じ作者の送信は 1 つの DO に並んで順に届く", async () => {
    const values = env as unknown as Record<string, unknown>;
    const original = { ...values };
    // 動かす版だけが違い、D1・R2・DO・Client Secret は同じ (ADR 1214)。
    const enter = (name: "beta" | "production") => {
      delete values.P5STAGE_ENVIRONMENT;
      Object.assign(values, environmentOrigins(name), {
        ...(name === "beta" ? { P5STAGE_ENVIRONMENT: name } : {}),
        PUBLIC_STATS_ORIGIN: "",
        PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
        GIST_SYNC_QUEUE: {
          idFromName: (user: string) => user,
          get: (user: string) => queueOf(Number(user)).queue,
        },
      });
    };
    try {
      enter("beta");
      await login(ALICE, "from-beta");
      const gist = await sketchWithGist();
      sqlite
        .prepare("UPDATE sketches SET gist_environment = ?")
        .run(gistScope());
      const base = gist.tip();
      const revisions: string[] = [];
      for (let i = 1; i <= 6; i += 1) {
        enter(i % 2 === 1 ? "beta" : "production");
        const tip: string = revisions.at(-1) ?? base;
        const { revision, result } = await accept(GIST_A, tip, sketchFiles(i));
        expect(result).toBe("added");
        revisions.push(revision);
        await wakeGistSync(ALICE, false);
        // 送るのは本番の Worker の DO。
        enter("production");
        await runUntil(Date.now() + SYNC_INTERVAL_MS / 2);
      }
      await runUntil(Date.now() + 2 * SYNC_INTERVAL_MS);
      expect([...queues.keys()]).toEqual([ALICE]);
      expectHistory(gist, base, revisions);
      expect(outboxCount()).toBe(0);
      expect((await readSyncState(db, GIST_A))?.stopped).toBeNull();
    } finally {
      for (const key of Object.keys(values))
        if (!(key in original)) delete values[key];
      Object.assign(values, original);
    }
  });

  it("作者が一致しない控えはトークンを送らず、未送信の版を残す", async () => {
    await login();
    await login(BOB);
    const gist = await sketchWithGist();
    await acceptMany(GIST_A, gist.tip(), 1);
    sqlite
      .prepare("UPDATE sketches SET owner_id = ? WHERE gist_id = ?")
      .run(BOB, GIST_A);
    await wake();
    await runUntil(START);
    expect(gist.requests).toHaveLength(0);
    expect(outboxCount()).toBe(1);
    expect((await readSyncState(db, GIST_A))?.stopped).toBe("mismatch");
  });

  it("5 秒おきの 720 版が、欠けも重なりも逆転もなく届く", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions: string[] = [];
    let tip = base;
    for (let i = 1; i <= 720; i += 1) {
      await runUntil(START + i * 5000);
      const { revision, result } = await accept(GIST_A, tip, sketchFiles(i));
      expect(result).toBe("added");
      revisions.push(revision);
      tip = revision;
      await wake();
    }
    await runUntil(START + 720 * 5000 + SYNC_INTERVAL_MS);

    expectHistory(gist, base, revisions);
    expect(outboxCount()).toBe(0);
    // 1 分に 1 回まで。
    expect(gist.posts()).toBeLessThanOrEqual(62);
    expect(gist.posts()).toBeGreaterThanOrEqual(59);
    for (const n of [1, 360, 720]) {
      expect(gist.show(revisions[n - 1]!, "sketch.js")).toBe(
        sketchFiles(n)["sketch.js"]
      );
    }
  }, 120_000);

  it("届いたのに応答を失っても、送り直しで重ならない", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 3);
    const real = gist.fetcher;
    let lost = false;
    gists.set(GIST_A, {
      fetcher: async (input: RequestInfo, init?: RequestInit) => {
        const response = await real(input, init);
        if (init?.method === "POST" && !lost) {
          lost = true;
          throw new TypeError("connection reset");
        }
        return response;
      },
    } as unknown as FakeGist);

    await wake();
    await runUntil(START);
    expect(lost).toBe(true);
    expect(gist.tip()).toBe(revisions[2]);
    expect(outboxCount()).toBe(3);

    // 待っている間に足された版は、次の回が続きとして送る。
    revisions.push(...(await acceptMany(GIST_A, revisions[2]!, 2, 4)));
    await wake();
    await runUntil(START + RETRY_BASE_MS);
    expectHistory(gist, base, revisions);
    expect(outboxCount()).toBe(0);
  });

  it("送っている間に足された版を消さず、次の回で送る", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 2);
    const real = gist.fetcher;
    gists.set(GIST_A, {
      fetcher: async (input: RequestInfo, init?: RequestInit) => {
        if (init?.method === "POST" && revisions.length === 2) {
          revisions.push(...(await acceptMany(GIST_A, revisions[1]!, 1, 3)));
        }
        return real(input, init);
      },
    } as unknown as FakeGist);

    await wake();
    await runUntil(START);
    expect(outboxCount()).toBe(1);
    expect(gist.tip()).toBe(revisions[1]);
    await runUntil(START + SYNC_INTERVAL_MS);
    expectHistory(gist, base, revisions);
  });

  it("長く溜まった控えは、上限ずつ分けて送り切る", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, MAX_SYNC_REVISIONS + 5);
    await wake();
    await runUntil(START);
    expect(outboxCount()).toBe(5);
    await runUntil(START + SYNC_INTERVAL_MS);
    expectHistory(gist, base, revisions);
  });

  it("Gist が外で編集されたら上書きせずに止め、控えを残し、ほかの作品は送る", async () => {
    await login();
    const gist = await sketchWithGist();
    const other = await sketchWithGist(GIST_B);
    const base = gist.tip();
    const otherBase = other.tip();
    await acceptMany(GIST_A, base, 2);
    const edited = gist.edit({ "sketch.js": "// GitHub の画面で直した\n" });
    vi.setSystemTime(START + 1000);
    const others = await acceptMany(GIST_B, otherBase, 2);

    await wake();
    await runUntil(START + SYNC_INTERVAL_MS);

    expect(gist.tip()).toBe(edited);
    expect(gist.posts()).toBe(0);
    expect(await readSyncState(db, GIST_A)).toMatchObject({
      syncedRevision: base,
      stopped: "diverged",
      stoppedTip: edited,
    });
    expect(outboxCount()).toBe(2);
    expectHistory(other, otherBase, others);
    // 止めている間も版は受け取る。
    const tip = (await readOutbox(db, GIST_A, base, 10)).at(-1)!.revision;
    expect((await accept(GIST_A, tip, sketchFiles(9))).result).toBe("added");
  });

  it("R2 のコピーが欠けた版は飛ばさず、手前までを送って止める", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 3);
    objects.delete(revisionKey(GIST_A, revisions[1]!));
    await wake();
    await runUntil(START + SYNC_INTERVAL_MS);
    expectHistory(gist, base, revisions.slice(0, 1));
    expect(await readSyncState(db, GIST_A)).toMatchObject({
      syncedRevision: revisions[0],
      stopped: "missing_copy",
    });
    expect(outboxCount()).toBe(2);
  });

  it("組み直した SHA が控えと合わない版は送らない", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const [revision] = await acceptMany(GIST_A, base, 1);
    objects.set(
      revisionKey(GIST_A, revision!),
      JSON.stringify(sketchFiles(99))
    );
    await wake();
    await runUntil(START);
    expect(gist.tip()).toBe(base);
    expect((await readSyncState(db, GIST_A))?.stopped).toBe("mismatch");
  });

  it("中身を送らないファイルが Gist に残り、p5stage が書くファイルも載る", async () => {
    await login();
    const gist = await sketchWithGist();
    const big = "x".repeat(2000) + "\n";
    const base = gist.edit({ "big.csv": big });
    await startSync(db, GIST_A, ALICE, base, START);
    const { sha } = await gitObject("blob", new TextEncoder().encode(big));
    const { revision } = await accept(GIST_A, base, sketchFiles(1), {
      extras: { files: { LICENSE: "CC BY 4.0\n" }, kept: { "big.csv": sha } },
    });
    await wake();
    await runUntil(START);
    expectHistory(gist, gist.history().at(-1)!, [base, revision]);
    expect(gist.names(revision)).toEqual([
      "LICENSE",
      "big.csv",
      "index.html",
      "sketch.js",
    ]);
    expect(gist.show(revision, "big.csv")).toBe(big);
  });

  it("消えた Gist は確かめてから凍結し、確かめられなければ待つ", async () => {
    await login();
    const gist = await sketchWithGist();
    await acceptMany(GIST_A, gist.tip(), 1);
    gists.delete(GIST_A);
    const frozen = () =>
      (
        sqlite
          .prepare(
            "SELECT gist_deleted_at AS at FROM sketches WHERE gist_id = ?"
          )
          .get(GIST_A) as { at: number | null }
      ).at;

    restStatus = 503;
    await wake();
    await runUntil(START);
    expect(frozen()).toBeNull();
    expect((await readSyncState(db, GIST_A))?.stopped).toBeNull();

    restStatus = 404;
    await runUntil(START + RETRY_BASE_MS);
    expect(frozen()).toBe(START + RETRY_BASE_MS);
    expect((await readSyncState(db, GIST_A))?.stopped).toBe("gone");
    expect(outboxCount()).toBe(1);
  });
});

describe("送る時刻", () => {
  it("2 つの作品でも作者ごとに 1 分に 1 回。急ぎは待たない", async () => {
    await login();
    const a = await sketchWithGist();
    const b = await sketchWithGist(GIST_B);
    await acceptMany(GIST_A, a.tip(), 1);
    await acceptMany(GIST_B, b.tip(), 1);
    await wake();
    await runUntil(START + SYNC_INTERVAL_MS - 1);
    expect(a.posts() + b.posts()).toBe(1);
    await runUntil(START + SYNC_INTERVAL_MS);
    expect(a.posts() + b.posts()).toBe(2);

    const at = START + SYNC_INTERVAL_MS + 5000;
    vi.setSystemTime(at);
    const { revision } = await accept(GIST_A, a.tip(), sketchFiles(2));
    await wake();
    await runUntil(at);
    expect(a.tip()).not.toBe(revision);
    expect(await markUrgent(db, GIST_A, revision)).toBe(true);
    await wake(ALICE, true);
    await runUntil(at);
    expect(a.tip()).toBe(revision);
    expect(await markUrgent(db, GIST_A, revision)).toBe(false);
  });

  it("送っている間に掛かった急ぎの alarm を、送り終えた側が延ばさない", async () => {
    await login();
    const gist = await sketchWithGist();
    const revisions = await acceptMany(GIST_A, gist.tip(), 1);
    const real = gist.fetcher;
    gists.set(GIST_A, {
      fetcher: async (input: RequestInfo, init?: RequestInit) => {
        const response = await real(input, init);
        if (init?.method === "POST" && revisions.length === 1) {
          const { revision } = await accept(
            GIST_A,
            revisions[0]!,
            sketchFiles(2),
            { urgent: true }
          );
          revisions.push(revision);
          await wake(ALICE, true);
        }
        return response;
      },
    } as unknown as FakeGist);
    await wake();
    await runUntil(START);
    expect(gist.tip()).toBe(revisions[1]);
  });

  it("急ぎの alarm を、後から来た急がない合図が延ばさない", async () => {
    await login();
    const gist = await sketchWithGist();
    const [first] = await acceptMany(GIST_A, gist.tip(), 1);
    await wake();
    await runUntil(START);
    const at = START + 5000;
    vi.setSystemTime(at);
    const { revision } = await accept(GIST_A, first!, sketchFiles(2), {
      urgent: true,
    });
    await wake(ALICE, true);
    await wake(ALICE, false);
    await runUntil(at);
    expect(gist.tip()).toBe(revision);
  });

  it.each([
    [429, 600],
    [403, 1800],
  ])("%i の待機指示は急ぎでも守り、明けたら全部送る", async (status, wait) => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 2);
    gist.override = () =>
      new Response("You have exceeded a secondary rate limit", {
        status,
        headers: { "Retry-After": String(wait) },
      });
    await wake();
    await runUntil(START);
    expect(gist.requests).toHaveLength(1);

    const urgent = await accept(GIST_A, revisions[1]!, sketchFiles(3), {
      urgent: true,
    });
    revisions.push(urgent.revision);
    await wake(ALICE, true);
    await runUntil(START + wait * 1000 - 1);
    expect(gist.requests).toHaveLength(1);

    gist.override = null;
    await runUntil(START + wait * 1000);
    expectHistory(gist, base, revisions);
  });

  it("一時的な失敗が続けば待ちを倍に延ばし、通れば元に戻す", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 1);
    gist.override = () => new Response("oops", { status: 502 });
    await wake();
    await runUntil(START + RETRY_BASE_MS * 3 - 1);
    expect(gist.requests).toHaveLength(2);
    await runUntil(START + RETRY_BASE_MS * 3);
    expect(gist.requests).toHaveLength(3);
    gist.override = null;
    await runUntil(START + RETRY_BASE_MS * 7);
    expectHistory(gist, base, revisions);
    expect(queueOf(ALICE).alarm).toBeNull();
  });
});

describe("作者のセッション", () => {
  it("ログアウトしていれば送らずに残し、ログインしたら続きから送る", async () => {
    const cookie = await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 2);
    await deleteSession(db, cookie);
    // 別の作者がログインしていても、そのトークンは使わない。
    await login(BOB);

    await wake();
    await runUntil(START + 10 * SYNC_INTERVAL_MS);
    expect(gist.requests).toHaveLength(0);
    expect(queueOf(ALICE).alarm).toBeNull();

    await login(ALICE, "second");
    await wake();
    await runUntil(Date.now());
    expectHistory(gist, base, revisions);
    expect(new Set(gist.requests.map((r) => r.authorization))).toEqual(
      new Set([`Basic ${btoa("x-access-token:second")}`])
    );
  });

  it("GitHub が認証を断ったら起き続けず、ログインし直せば送る", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 1);
    gist.override = () => new Response("", { status: 401 });
    await wake();
    await runUntil(START + 10 * SYNC_INTERVAL_MS);
    expect(gist.requests).toHaveLength(1);

    gist.override = null;
    await login(ALICE, "fresh");
    await wake();
    await runUntil(Date.now());
    expectHistory(gist, base, revisions);
  });

  it("認証を断られたら送れずにいる印を立て、保存の合図では下ろさず、ログインし直しで下ろす (#1041)", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 1);
    gist.override = () => new Response("", { status: 401 });
    expect(await wake()).toEqual({ signedOut: false });
    await runUntil(START + SYNC_INTERVAL_MS);
    expect(await queueOf(ALICE).queue.status()).toEqual({ signedOut: true });

    // 保存のたびの合図 (`wake`) では下ろさない。トークンはまだ通らない。
    expect(await wake()).toEqual({ signedOut: true });
    await runUntil(START + 10 * SYNC_INTERVAL_MS);
    expect(await queueOf(ALICE).queue.status()).toEqual({ signedOut: true });

    // ログインし直した合図で下ろす。送るのは断られた後の待ちが明けてから。
    gist.override = null;
    await login(ALICE, "fresh");
    expect(await queueOf(ALICE).queue.wake(ALICE, false, true)).toEqual({
      signedOut: false,
    });
    await runUntil(Date.now() + SYNC_INTERVAL_MS);
    expectHistory(gist, base, revisions);
    expect(await queueOf(ALICE).queue.status()).toEqual({ signedOut: false });
  });

  it("送れずにいる印は、ログインし直さなくても届いたら下ろす。トークンが無いときも立てる", async () => {
    const cookie = await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    const revisions = await acceptMany(GIST_A, base, 2);
    await deleteSession(db, cookie);
    await wake();
    await runUntil(START + SYNC_INTERVAL_MS);
    expect(gist.requests).toHaveLength(0);
    expect(await queueOf(ALICE).queue.status()).toEqual({ signedOut: true });

    // 別の端末のセッションが残っていた (合図はログインからではなく保存から)。
    await login(ALICE, "other-device");
    await wake();
    await runUntil(Date.now() + SYNC_INTERVAL_MS);
    expectHistory(gist, base, revisions);
    expect(await queueOf(ALICE).queue.status()).toEqual({ signedOut: false });
  });

  it("期限の切れたセッションと、開かない封筒は使わない", async () => {
    const key = await deriveTokenKey("secret");
    await login();
    expect(await readUserToken(db, key, ALICE, START)).toBe(`token-${ALICE}`);
    expect(await readUserToken(db, key, BOB, START)).toBeNull();
    const far = START + 400 * 24 * 60 * 60_000;
    expect(await readUserToken(db, key, ALICE, far)).toBeNull();
    const rotated = await deriveTokenKey("rotated");
    expect(await readUserToken(db, rotated, ALICE, START)).toBeNull();
  });

  it("トークンをログにも控えにも書かない", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await login(ALICE, "gho_very_secret");
    const gist = await sketchWithGist();
    await acceptMany(GIST_A, gist.tip(), 1);
    gist.override = () => new Response("gho_very_secret", { status: 500 });
    await wake();
    await runUntil(START + RETRY_BASE_MS);
    const tables = ["gist_outbox", "gist_sync_state"].map((table) =>
      sqlite.prepare(`SELECT * FROM ${table}`).all()
    );
    const written = JSON.stringify([log.mock.calls, error.mock.calls, tables]);
    expect(log.mock.calls.length).toBeGreaterThan(0);
    expect(written).not.toContain("gho_very_secret");
  });

  it("日次の Cron は、滞留していて今なら送れる作者だけを起こす", async () => {
    const gist = await sketchWithGist();
    const other = await sketchWithGist(GIST_B, BOB);
    await acceptMany(GIST_A, gist.tip(), 2);
    await accept(GIST_B, other.tip(), sketchFiles(1), { userId: BOB });
    await login(ALICE);
    const now = START + 1000;
    expect(await listStalledAuthors(db, now, now, 10)).toEqual([ALICE]);
    expect(await listStalledAuthors(db, START, now, 10)).toEqual([]);
  });
});

describe("送れずにいる印の改め方 (#1041)", () => {
  const cases: [string, SyncOutcome, boolean, boolean][] = [
    ["トークンが無い・断られた", { kind: "signed_out" }, false, true],
    ["届いた", { kind: "synced", gistId: GIST_A, revisions: 1 }, true, false],
    [
      "GitHub の答えで止めた (トークンは通った)",
      { kind: "stopped", gistId: GIST_A, reason: "diverged" },
      true,
      false,
    ],
    [
      "GitHub が中身を断った (トークンは通った)",
      { kind: "stopped", gistId: GIST_A, reason: "rejected" },
      true,
      false,
    ],
    [
      "送る前に止めた (トークンは分からない)",
      { kind: "stopped", gistId: GIST_A, reason: "missing_copy" },
      true,
      true,
    ],
    [
      "待ってやり直す",
      { kind: "retry", gistId: GIST_A, cause: "unavailable" },
      true,
      true,
    ],
    ["送る版が無い", { kind: "idle" }, true, true],
    ["まだ送る時刻ではない", { kind: "early" }, false, false],
  ];
  it.each(cases)("%s", (_, outcome, previous, expected) => {
    expect(signedOutAfter(previous, outcome)).toBe(expected);
  });
});

describe("エディタに見せる控えの様子 (#1041)", () => {
  it("同期していない Gist は null、版の数と止めた理由を返し、届いたら 0 版", async () => {
    expect(await readSyncStatus(db, GIST_A)).toBeNull();
    await login();
    const gist = await sketchWithGist();
    expect(await readSyncStatus(db, GIST_A)).toEqual({
      pending: 0,
      stopped: null,
    });

    await acceptMany(GIST_A, gist.tip(), 3);
    expect(await readSyncStatus(db, GIST_A)).toEqual({
      pending: 3,
      stopped: null,
    });

    await wake();
    await runUntil(Date.now());
    expect(await readSyncStatus(db, GIST_A)).toEqual({
      pending: 0,
      stopped: null,
    });

    await acceptMany(GIST_A, gist.tip(), 1, 4);
    await stopSync(db, GIST_A, "diverged", null, Date.now());
    expect(await readSyncStatus(db, GIST_A)).toEqual({
      pending: 1,
      stopped: "diverged",
    });
  });

  it("ほかの Gist の控えを数えない", async () => {
    const gist = await sketchWithGist();
    const other = await sketchWithGist(GIST_B, BOB);
    await acceptMany(GIST_A, gist.tip(), 2);
    await accept(GIST_B, other.tip(), sketchFiles(1), { userId: BOB });
    expect((await readSyncStatus(db, GIST_A))?.pending).toBe(2);
    expect((await readSyncStatus(db, GIST_B))?.pending).toBe(1);
  });
});

describe("片付けと削除", () => {
  it("最新 N 版の外でも、Gist に届いていない版は片付けない", async () => {
    const gist = await sketchWithGist();
    const base = gist.tip();
    const [pending] = await acceptMany(GIST_A, base, 1);
    const insert = sqlite.prepare(
      "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
    );
    insert.run(GIST_A, base, 1);
    insert.run(GIST_A, pending!, 2);
    for (let i = 0; i < REVISION_RETENTION; i += 1) {
      insert.run(GIST_A, String(i).padStart(40, "0"), 10 + i);
    }
    const report = await retainRevisions(db, bucket, START);
    expect(report.removed).toBe(1);
    const left = sqlite
      .prepare("SELECT revision FROM gist_revisions WHERE revision IN (?, ?)")
      .all(base, pending!);
    expect(left).toEqual([{ revision: pending }]);
    expect(objects.has(revisionKey(GIST_A, pending!))).toBe(true);
  });

  it("作品を消すと控えも消え、後から送らない", async () => {
    await login();
    const gist = await sketchWithGist();
    const base = gist.tip();
    await acceptMany(GIST_A, base, 2);
    await wake();
    expect(
      await deleteSketch(db, `sk-${GIST_A.slice(0, 10)}`, ALICE, START)
    ).toBe(GIST_A);
    expect(outboxCount()).toBe(0);
    expect(await readSyncState(db, GIST_A)).toBeNull();
    await runUntil(START + SYNC_INTERVAL_MS);
    expect(gist.tip()).toBe(base);
  });
});
