/**
 * Gist へ後から送る保存 (#1014 / ADR 0153)。
 *
 * 保存の経路が版を受け取る所 (`push-save.ts`) を、本物の控え・本物の送り手 (`GistSyncQueue`)・
 * 実際の `git receive-pack` に繋いで確かめる。偽物は R2 (キーと中身の Map) と DO のストレージ
 * だけ (`gist-sync.test.ts` と同じ土台)。約束は次のとおり。
 *
 * - 受け取った版は、`LICENSE` とタイトルファイルを添えた一式のツリーとして、順に Gist へ届く。
 *   作者が消したファイル・古いタイトルファイルは届いた版に残らない
 * - 編集元が最後の版でなければ断り、何も書かない。同じ版の上の 2 つの保存は片方だけが通る
 * - コピーを書けなければ控えに載せない
 * - 組み直せない Gist (1MB 超で読めなかったファイルがある) は同期を始めない
 */

import type { DatabaseSync } from "node:sqlite";

import { LICENSE_FILE, type SketchFiles } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GistContent } from "../src/lib/github/gist";
import { deriveTokenKey } from "../src/lib/session/crypto";
import { createSession } from "../src/lib/session/store";
import {
  hasPendingSync,
  lastRevision,
  readSyncState,
} from "../src/lib/sketches/gist-outbox";
import {
  titleFileContent,
  titleFileName,
} from "../src/lib/sketches/gist-payload";
import { GistSyncQueue } from "../src/lib/sketches/gist-sync-queue";
import {
  isPushUser,
  pushRevision,
  startPushSync,
  type PushRevisionInput,
  type PushSaveDeps,
} from "../src/lib/sketches/push-save";
import { revisionKey } from "../src/lib/sketches/revision-store";

import { FakeGist } from "./helpers/fake-gist";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

vi.mock("cloudflare:workers", () => ({
  env: {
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
const START = Date.UTC(2026, 11, 17, 1, 0, 0);
const GIST = "cccccccccccccccccccc";
const LICENSE = "CC BY 4.0 — alice\n";

let sqlite: DatabaseSync;
let db: D1Database;
let objects: Map<string, string>;
let bucket: R2Bucket;
/** R2 への書き込みを断る (R2 の不調)。 */
let failPut: boolean;
let gist: FakeGist;
let alarm: number | null;
let queue: GistSyncQueue;
let deps: PushSaveDeps;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  sqlite
    .prepare(
      "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, 'alice', NULL, 0, 0)"
    )
    .run(ALICE);
  sqlite
    .prepare(
      `INSERT INTO sketches (id, owner_id, title, visibility, gist_id, created_at, updated_at)
       VALUES ('sk-push', ?, '作品', 'unlisted', ?, 0, 0)`
    )
    .run(ALICE, GIST);
  objects = new Map();
  failPut = false;
  bucket = {
    put: async (key: string, value: string) => {
      if (failPut) throw new Error("R2 が応えない");
      objects.set(key, value);
    },
    get: async (key: string) => {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
    delete: async (keys: string[]) => {
      for (const key of keys) objects.delete(key);
    },
  } as unknown as R2Bucket;
  deps = { db, bucket, clock: Date.now };

  gist = new FakeGist(GIST);
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(String(input));
    return url.pathname.startsWith(`/${GIST}.git/`)
      ? gist.fetcher(input, init)
      : new Response("not found", { status: 404 });
  }) as typeof fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);

  alarm = null;
  const values = new Map<string, unknown>();
  queue = new GistSyncQueue(
    {
      storage: {
        get: async (key: string) => values.get(key),
        put: async (key: string, value: unknown) => void values.set(key, value),
        getAlarm: async () => alarm,
        setAlarm: async (at: number) => {
          alarm = at;
        },
      },
    } as unknown as DurableObjectState,
    { DB: db, CONTENT: bucket } as unknown as Env
  );
  await createSession(
    db,
    await deriveTokenKey("secret"),
    { id: ALICE, login: "alice", avatarUrl: null },
    "token-alice",
    Date.now()
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 今の Gist を REST で読んだ姿 (`fetchGist` の戻り値)。 */
function contentOf(files: SketchFiles, truncated: string[] = []): GistContent {
  return {
    id: GIST,
    url: `https://gist.github.com/alice/${GIST}`,
    revision: gist.tip(),
    committedAt: START,
    files,
    truncated,
    description: "作品 — p5stage",
    ownerId: ALICE,
    isPublic: false,
    license: null,
    titleFiles: [],
  };
}

const INITIAL = { "index.html": "<!doctype html>\n", "sketch.js": "// 0\n" };

async function start(): Promise<void> {
  const started = await startPushSync(
    deps,
    GIST,
    ALICE,
    contentOf(INITIAL),
    gist.tip()
  );
  expect(started).toEqual({ kind: "started" });
}

const input = (
  baseRevision: string,
  files: SketchFiles,
  title = "作品"
): PushRevisionInput => ({
  gistId: GIST,
  userId: ALICE,
  authorLogin: "alice",
  files,
  title,
  aiInvolvement: null,
  license: LICENSE,
  baseRevision,
});

/** 版を受け取って、その版の ID を返す (1 秒ずつ時計を進める)。 */
async function save(
  base: string,
  files: SketchFiles,
  title?: string
): Promise<string> {
  vi.setSystemTime(Date.now() + 1000);
  const result = await pushRevision(deps, input(base, files, title));
  if (result.kind !== "saved")
    throw new Error(`保存が断られた: ${result.kind}`);
  return result.revision;
}

/** 送り手を起こし、鳴る alarm を鳴らし切る。 */
async function flush(): Promise<void> {
  await queue.wake(ALICE, true);
  for (let fired = 0; alarm !== null; fired += 1) {
    if (fired > 50) throw new Error("alarm が止まらない");
    vi.setSystemTime(Math.max(alarm, Date.now()));
    alarm = null;
    await queue.alarm();
  }
}

const outboxCount = () =>
  Number(
    (
      sqlite.prepare("SELECT COUNT(*) AS n FROM gist_outbox").get() as {
        n: number;
      }
    ).n
  );

describe("isPushUser", () => {
  it("カンマ区切りの ID に載っている利用者だけを push で受ける", () => {
    expect(isPushUser("7, 8", 7)).toBe(true);
    expect(isPushUser("7,8", 8)).toBe(true);
    expect(isPushUser("17", 7)).toBe(false);
    expect(isPushUser("", 7)).toBe(false);
    expect(isPushUser(undefined, 7)).toBe(false);
  });
});

describe("startPushSync", () => {
  it("今の先端から同期を始め、先端のコピーを書く", async () => {
    const tip = gist.tip();
    await start();
    expect(await readSyncState(db, GIST)).toMatchObject({
      userId: ALICE,
      syncedRevision: tip,
    });
    expect(objects.has(revisionKey(GIST, tip))).toBe(true);
    expect(await lastRevision(db, GIST)).toBe(tip);
  });

  it("1MB 超で読めなかったファイルがある Gist は始めない", async () => {
    const started = await startPushSync(
      deps,
      GIST,
      ALICE,
      contentOf(INITIAL, ["big.bin"]),
      gist.tip()
    );
    expect(started).toEqual({ kind: "unsupported" });
    expect(await readSyncState(db, GIST)).toBeNull();
  });

  it("編集元が今の先端でなければ始めずに、先端を返す", async () => {
    const tip = gist.tip();
    const started = await startPushSync(
      deps,
      GIST,
      ALICE,
      contentOf(INITIAL),
      "0".repeat(40)
    );
    expect(started).toEqual({ kind: "conflict", currentRevision: tip });
    expect(await readSyncState(db, GIST)).toBeNull();
  });

  it("2 つ目の要求が始めても、控えに積んだ版の親を動かさない", async () => {
    await start();
    const first = await save(gist.tip(), { "sketch.js": "// 1\n" });
    // 別のタブが同じ先端から始めようとした。
    await start();
    expect(await lastRevision(db, GIST)).toBe(first);
  });
});

describe("pushRevision", () => {
  it("受け取った版は、LICENSE とタイトルファイルを添えた一式として順に Gist へ届く", async () => {
    const base = gist.tip();
    await start();
    const r1 = await save(base, {
      "index.html": "<!doctype html>\n",
      "sketch.js": "// 1\n",
      "notes.md": "メモ\n",
    });
    // 作者が notes.md を消し、作品名を変えた。
    const r2 = await save(
      r1,
      { "index.html": "<!doctype html>\n", "sketch.js": "// 2\n" },
      "新しい名前"
    );
    expect(await lastRevision(db, GIST)).toBe(r2);
    expect(await hasPendingSync(db, ALICE)).toBe(true);

    await flush();

    expect(gist.history()).toEqual([r2, r1, base]);
    expect(gist.show(r1, "notes.md")).toBe("メモ\n");
    expect(gist.show(r1, LICENSE_FILE)).toBe(LICENSE);
    expect(gist.show(r1, titleFileName("作品"))).toBe(titleFileContent("作品"));
    // 消したファイルと古いタイトルファイルは、届いた版のツリーに無い。
    expect(gist.names(r2)).toHaveLength(4);
    expect(gist.show(r2, titleFileName("新しい名前"))).toBe(
      titleFileContent("新しい名前")
    );
    expect(() => gist.show(r2, "notes.md")).toThrow();
    expect(() => gist.show(r2, titleFileName("作品"))).toThrow();
    expect(outboxCount()).toBe(0);
    expect(await hasPendingSync(db, ALICE)).toBe(false);
    expect(await lastRevision(db, GIST)).toBe(r2);
  });

  it("R2 のコピーには作者のファイルだけを書き、台帳にも載せる", async () => {
    await start();
    const files = { "sketch.js": "// 1\n" };
    const revision = await save(gist.tip(), files);
    expect(
      JSON.parse(objects.get(revisionKey(GIST, revision)) ?? "null")
    ).toEqual(files);
    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM gist_revisions WHERE gist_id = ? AND revision = ?"
        )
        .get(GIST, revision)
    ).toEqual({ n: 1 });
  });

  it("編集元が最後の版でなければ断り、何も書かない", async () => {
    const base = gist.tip();
    await start();
    const r1 = await save(base, { "sketch.js": "// 1\n" });
    const before = objects.size;

    const result = await pushRevision(
      deps,
      input(base, { "sketch.js": "// x\n" })
    );

    expect(result).toEqual({ kind: "conflict", currentRevision: r1 });
    expect(objects.size).toBe(before);
    expect(outboxCount()).toBe(1);
  });

  it("同じ版の上の 2 つの保存は、片方だけが通る", async () => {
    const base = gist.tip();
    await start();
    const results = await Promise.all([
      pushRevision(deps, input(base, { "sketch.js": "// tab A\n" })),
      pushRevision(deps, input(base, { "sketch.js": "// tab B\n" })),
    ]);
    const saved = results.filter((result) => result.kind === "saved");
    const conflicts = results.filter((result) => result.kind === "conflict");
    expect(saved).toHaveLength(1);
    expect(conflicts).toEqual([
      {
        kind: "conflict",
        currentRevision: (saved[0] as { revision: string }).revision,
      },
    ]);
    expect(outboxCount()).toBe(1);

    await flush();
    expect(gist.history()).toHaveLength(2);
  });

  it("コピーを書けなければ投げ、控えに載せない", async () => {
    const base = gist.tip();
    await start();
    failPut = true;
    await expect(
      pushRevision(deps, input(base, { "sketch.js": "// 1\n" }))
    ).rejects.toThrow();
    expect(outboxCount()).toBe(0);
    expect(await lastRevision(db, GIST)).toBe(base);
  });

  it("同期を始めていない Gist には使わない", async () => {
    await expect(
      pushRevision(deps, input(gist.tip(), { "sketch.js": "// 1\n" }))
    ).rejects.toThrow();
  });
});
