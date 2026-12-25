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
 * - 1MB 超で読めなかったファイルは、`raw_url` から読んだ blob の SHA だけで以後の版のツリーに残す。
 *   SHA が分からないファイルがある Gist は同期を始めない (#1020)
 * - ファイルが 300 を超え、一覧に載りきらない Gist は同期を始めず、PATCH に残す (#1192)
 * - 区切った版は Gist に届くのを待たずに作品の顔になり、後から届いても顔は変わらない (#1173)
 * - 手動保存・提出の版は急ぎにする (#1017)
 */

import type { DatabaseSync } from "node:sqlite";

import { LICENSE_FILE, type SketchFiles } from "@p5stage/shared";
import { env as workerEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchGist, type GistContent } from "../src/lib/github/gist";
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
  pushRevisions,
  startPushSync,
  type PushRevisionsInput,
  type PushSaveDeps,
} from "../src/lib/sketches/push-save";
import {
  chooseSaveRoute,
  hurryRevision,
  syncingKeptNames,
} from "../src/lib/sketches/push-save-flow";
import { revisionKey } from "../src/lib/sketches/revision-store";
import { sealEdit } from "../src/lib/sketches/seal";
import { getSketch } from "../src/lib/sketches/store";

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
/** 作者の送り手を起こした呼び出し (急ぎか)。 */
let woken: boolean[];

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
  woken = [];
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
    {
      DB: db,
      CONTENT: bucket,
    } as unknown as Env
  );
  // Worker の置き場から使う部品 (`hurryRevision`) が見る env。
  Object.assign(workerEnv, {
    DB: db,
    GIST_SYNC_QUEUE: {
      idFromName: (name: string) => name,
      get: () => ({
        wake: async (userId: number, urgent: boolean) => {
          woken.push(urgent);
          await queue.wake(userId, urgent);
        },
      }),
    },
  });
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
function contentOf(
  files: SketchFiles,
  truncated: string[] = [],
  truncatedBlobs: Record<string, string> = {}
): GistContent {
  return {
    id: GIST,
    url: `https://gist.github.com/alice/${GIST}`,
    revision: gist.tip(),
    committedAt: START,
    files,
    truncated,
    truncatedBlobs,
    fileListIncomplete: false,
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
  title = "作品",
  urgent = false
): PushRevisionsInput => ({
  gistId: GIST,
  userId: ALICE,
  authorLogin: "alice",
  runs: [{ files, license: LICENSE }],
  title,
  aiInvolvement: null,
  baseRevision,
  urgent,
});

/** 版を受け取って、その版の ID を返す (1 秒ずつ時計を進める)。 */
async function save(
  base: string,
  files: SketchFiles,
  title?: string,
  urgent?: boolean
): Promise<string> {
  vi.setSystemTime(Date.now() + 1000);
  const result = await pushRevisions(deps, input(base, files, title, urgent));
  if (result.kind !== "saved")
    throw new Error(`保存が断られた: ${result.kind}`);
  return result.revisions.at(-1)!;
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

  it("* だけなら全員を push で受ける。ID に混ぜた * は効かない (#909)", () => {
    expect(isPushUser("*", 7)).toBe(true);
    expect(isPushUser(" * ", 8)).toBe(true);
    expect(isPushUser("8,*", 7)).toBe(false);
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

  it("1MB 超で読めなかったファイルの SHA が 1 つでも分からなければ始めない", async () => {
    const started = await startPushSync(
      deps,
      GIST,
      ALICE,
      contentOf(INITIAL, ["big.bin", "big.csv"], { "big.csv": "1".repeat(40) }),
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

describe("1MB 超で読めなかったファイルを残す (#1020)", () => {
  const BIG = "big.csv";

  /** 偽 Gist に大きなファイルを置き、REST が truncated で返す姿から同期を始める。 */
  async function startWithBig(sha?: string): Promise<string> {
    const base = gist.edit({ [BIG]: "a,b\n1,2\n" });
    const blob =
      sha ??
      git(gist.bare, ["rev-parse", `${base}:${BIG}`])
        .toString()
        .trim();
    const started = await startPushSync(
      deps,
      GIST,
      ALICE,
      contentOf(INITIAL, [BIG], { [BIG]: blob }),
      base
    );
    expect(started).toEqual({ kind: "started" });
    return base;
  }

  it("中身を送らずに、以後の版のツリーへ同じ blob のまま残す", async () => {
    const base = await startWithBig();
    const blob = git(gist.bare, ["rev-parse", `${base}:${BIG}`])
      .toString()
      .trim();
    expect((await readSyncState(db, GIST))?.kept).toEqual({ [BIG]: blob });

    const r1 = await save(base, { ...INITIAL, "sketch.js": "// 1\n" });
    const r2 = await save(
      r1,
      { ...INITIAL, "sketch.js": "// 2\n" },
      "新しい名前"
    );
    await flush();

    expect(gist.history().slice(0, 3)).toEqual([r2, r1, base]);
    for (const revision of [r1, r2]) {
      expect(
        git(gist.bare, ["rev-parse", `${revision}:${BIG}`])
          .toString()
          .trim()
      ).toBe(blob);
    }
    expect(gist.show(r2, BIG)).toBe("a,b\n1,2\n");
    expect(gist.show(r2, "sketch.js")).toBe("// 2\n");
    expect(outboxCount()).toBe(0);
    expect((await readSyncState(db, GIST))?.stopped).toBeNull();
  });

  it("誤った SHA を読んでいても Gist の先端を動かさずに止める", async () => {
    // Gist に無い blob を指すツリーは、受け手 (receive-pack) が断る。
    const base = await startWithBig("2".repeat(40));
    await save(base, { ...INITIAL, "sketch.js": "// 1\n" });
    await flush();

    expect(gist.tip()).toBe(base);
    expect((await readSyncState(db, GIST))?.stopped).toBe("rejected");
    expect(outboxCount()).toBe(1);
  });

  it("作者のファイルが残すファイルと同じ名前なら断り、何も書かない", async () => {
    const base = await startWithBig();
    const result = await pushRevisions(
      deps,
      input(base, { ...INITIAL, [BIG]: "上書き\n" })
    );
    expect(result).toEqual({ kind: "kept_conflict", names: [BIG], index: 0 });
    expect(outboxCount()).toBe(0);
    expect(await lastRevision(db, GIST)).toBe(base);
  });

  it("タイトルファイルの名前が残すファイルと重なれば、タイトルファイルを書かない", async () => {
    const titleFile = titleFileName("作品");
    const base = gist.edit({ [titleFile]: "目印の無い大きなメモ\n" });
    const blob = git(gist.bare, ["rev-parse", `${base}:${titleFile}`])
      .toString()
      .trim();
    await startPushSync(
      deps,
      GIST,
      ALICE,
      contentOf(INITIAL, [titleFile], { [titleFile]: blob }),
      base
    );
    const r1 = await save(base, { ...INITIAL, "sketch.js": "// 1\n" });
    await flush();

    expect(gist.show(r1, titleFile)).toBe("目印の無い大きなメモ\n");
  });

  it("開く・派生の側へ、残すファイルの名前を返す", async () => {
    expect(await syncingKeptNames(GIST)).toBeNull();
    await startWithBig();
    expect(await syncingKeptNames(GIST)).toEqual([BIG]);
  });
});

describe("UTF-8 でないファイルがある Gist (#1187)", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff,
  ]);
  const API = "https://api.example";

  beforeEach(() => {
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === API) return gist.rest(url, ALICE, init);
      return gist.fetcher(input, init);
    }) as typeof fetch);
  });

  it("読んで後から送っても、画像の中身を書き換えない", async () => {
    const base = gist.edit({ "photo.png": PNG });
    const content = await fetchGist(API, "token", GIST, ALICE);
    expect(content.files).toEqual(INITIAL);
    expect(content.truncated).toEqual(["photo.png"]);

    expect(await startPushSync(deps, GIST, ALICE, content, base)).toEqual({
      kind: "started",
    });
    const revision = await save(base, {
      ...content.files,
      "sketch.js": "// 1\n",
    });
    await flush();

    expect(gist.tip()).toBe(revision);
    expect(gist.show(revision, "sketch.js")).toBe("// 1\n");
    expect(
      new Uint8Array(git(gist.bare, ["show", `${revision}:photo.png`]))
    ).toEqual(PNG);
  });

  it("制御文字のあるファイルは編集でき、元のまま届く", async () => {
    const text = 'print("\\u001b[1m"); // \u001b\n';
    const base = gist.edit({ "sketch.js": text });
    const content = await fetchGist(API, "token", GIST, ALICE);
    expect(content.files["sketch.js"]).toBe(text);
    await startPushSync(deps, GIST, ALICE, content, base);
    const revision = await save(base, { ...content.files, "a.js": "a\n" });
    await flush();
    expect(gist.show(revision, "sketch.js")).toBe(text);
  });
});

describe("ファイルが 300 を超える Gist (#1192)", () => {
  const API = "https://api.example";

  beforeEach(() => {
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === API) return gist.rest(url, ALICE, init);
      return gist.fetcher(input, init);
    }) as typeof fetch);
    Object.assign(workerEnv, {
      CONTENT: bucket,
      GIST_PUSH_USER_IDS: String(ALICE),
    });
  });

  /**
   * p5stage が書いた 2 つと作者のファイルを合わせて `total` 件にする。版の ID を返す。
   * 一覧からあふれるのは、名前順で最後の足したファイル。
   */
  function fill(total: number): string {
    const extra = Object.fromEntries(
      Array.from({ length: total - 4 }, (_, i) => [
        `z${String(i).padStart(3, "0")}.js`,
        "// z\n",
      ])
    );
    const base = gist.edit({
      ...extra,
      [LICENSE_FILE]: LICENSE,
      [titleFileName("作品")]: titleFileContent("作品"),
    });
    expect(gist.names(base)).toHaveLength(total);
    return base;
  }

  const route = async (base: string) =>
    chooseSaveRoute(
      (await getSketch(db, "sk-push"))!,
      GIST,
      API,
      "token",
      base
    );

  it("一覧に載りきらなければ同期を始めず、PATCH で受ける", async () => {
    const base = fill(301);
    const content = await fetchGist(API, "token", GIST, ALICE);
    expect(await startPushSync(deps, GIST, ALICE, content, base)).toEqual({
      kind: "unsupported",
    });
    expect(await route(base)).toEqual({ kind: "patch" });
    expect(await readSyncState(db, GIST)).toBeNull();
    expect(objects.size).toBe(0);
  });

  it("ちょうど 300 なら同期を始め、届いた版からどのファイルも消えない", async () => {
    const base = fill(300);
    expect(await route(base)).toEqual({ kind: "push" });
    const { files } = await fetchGist(API, "token", GIST, ALICE);
    const revision = await save(base, { ...files, "sketch.js": "// 1\n" });
    await flush();

    expect(gist.tip()).toBe(revision);
    expect(gist.names(revision)).toEqual(gist.names(base));
    expect(gist.show(revision, "sketch.js")).toBe("// 1\n");
  });
});

describe("pushRevisions", () => {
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

    const result = await pushRevisions(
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
      pushRevisions(deps, input(base, { "sketch.js": "// tab A\n" })),
      pushRevisions(deps, input(base, { "sketch.js": "// tab B\n" })),
    ]);
    const saved = results.filter((result) => result.kind === "saved");
    const conflicts = results.filter((result) => result.kind === "conflict");
    expect(saved).toHaveLength(1);
    expect(conflicts).toEqual([
      {
        kind: "conflict",
        currentRevision: saved[0]?.revisions.at(-1),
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
      pushRevisions(deps, input(base, { "sketch.js": "// 1\n" }))
    ).rejects.toThrow();
    expect(outboxCount()).toBe(0);
    expect(await lastRevision(db, GIST)).toBe(base);
  });

  it("同期を始めていない Gist には使わない", async () => {
    await expect(
      pushRevisions(deps, input(gist.tip(), { "sketch.js": "// 1\n" }))
    ).rejects.toThrow();
  });
});

describe("区切り・手動保存・提出 (#1017)", () => {
  /** 配信の版を進める (保存の経路の `advanceRevision` に当たる所だけ)。 */
  const advance = (revision: string) =>
    sqlite
      .prepare("UPDATE sketches SET current_revision = ? WHERE id = 'sk-push'")
      .run(revision);
  const face = () =>
    (
      sqlite
        .prepare("SELECT published_revision FROM sketches WHERE id = 'sk-push'")
        .get() as { published_revision: string | null }
    ).published_revision;
  const urgentOf = (revision: string) =>
    (
      sqlite
        .prepare("SELECT urgent FROM gist_outbox WHERE revision = ?")
        .get(revision) as { urgent: number } | undefined
    )?.urgent;

  it("push が遅れていても区切った版がすぐ顔になり、届いても顔は変わらない (#1173)", async () => {
    await start();
    const r1 = await save(gist.tip(), { "sketch.js": "// 1\n" });
    advance(r1);

    expect(await sealEdit(db, "sk-push", Date.now())).toEqual({
      revision: r1,
      unsyncedBy: ALICE,
    });
    expect(gist.history()).not.toContain(r1);
    expect(face()).toBe(r1);
    expect(urgentOf(r1)).toBe(1);

    await flush();

    expect(gist.history()[0]).toBe(r1);
    expect(face()).toBe(r1);
  });

  it("区切った後に続けて書いた版が一緒に届いても、顔は区切った版のまま", async () => {
    await start();
    const r1 = await save(gist.tip(), { "sketch.js": "// 1\n" });
    advance(r1);
    await sealEdit(db, "sk-push", Date.now());
    const r2 = await save(r1, { "sketch.js": "// 2\n" });
    advance(r2);

    await flush();

    expect(gist.history().slice(0, 2)).toEqual([r2, r1]);
    expect(face()).toBe(r1);
  });

  it("手動保存の版は急ぎ、自動保存の版は急がない", async () => {
    await start();
    const auto = await save(gist.tip(), { "sketch.js": "// 1\n" });
    const manual = await save(auto, { "sketch.js": "// 2\n" }, "作品", true);
    expect(urgentOf(auto)).toBe(0);
    expect(urgentOf(manual)).toBe(1);
  });

  it("提出した版が控えにあれば急ぎにして送り手を急ぎで起こし、届いていれば何もしない", async () => {
    await start();
    const r1 = await save(gist.tip(), { "sketch.js": "// 1\n" });
    const sketch = { ownerId: ALICE, gistId: GIST };

    await hurryRevision(sketch, r1);
    expect(urgentOf(r1)).toBe(1);
    expect(woken).toEqual([true]);
    expect(alarm).toBe(Date.now());

    await flush();
    await hurryRevision(sketch, r1);
    expect(woken).toEqual([true]);
  });
});
