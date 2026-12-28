/**
 * Gist の外部編集と競合しない変更の自動の統合 (#1183 / ADR 0153)。
 *
 * 保存の経路 (`pushRevision`) で受けた版を、送り手 (`runGistSync`) が実際の `git receive-pack` の裏の
 * Gist へ送る。D1 は実際のマイグレーションを当てた SQLite。約束は次のとおり。
 *
 * - 両方の変更を失わないと言い切れるときだけ統合し、途中の版も順に全部届ける
 * - 言い切れなければ Gist・控え・対応表・作品のどれも変えずに止める
 * - 統合の途中で Gist や控えが動いても、上書き・欠落・重複が起きない
 * - 共有した・提出した旧い版の ID が、その後も開ける
 */

import type { DatabaseSync } from "node:sqlite";

import type { SketchFiles } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gitObject } from "../src/lib/github/git-objects";
import { contentVerdict } from "../src/lib/sketches/fingerprint";
import {
  lastRevision,
  readOutbox,
  readSyncState,
  startSync,
} from "../src/lib/sketches/gist-outbox";
import { MAX_REBASE_REVISIONS } from "../src/lib/sketches/gist-rebase";
import {
  INITIAL_SCHEDULE,
  runGistSync,
  type SyncOutcome,
  type SyncSchedule,
} from "../src/lib/sketches/gist-sync";
import { pushRevisions } from "../src/lib/sketches/push-save";
import { storeRevisionIn } from "../src/lib/sketches/publish";
import { findReplacement } from "../src/lib/sketches/revision-aliases";
import { allNotes, writeNote } from "../src/lib/sketches/revision-notes";
import { listRevisions } from "../src/lib/sketches/revision-log";
import { getRevision, revisionKey } from "../src/lib/sketches/revision-store";
import { sealEdit } from "../src/lib/sketches/seal";
import { deleteSketch, setCurrentRevision } from "../src/lib/sketches/store";

import { FakeGist, git } from "./helpers/fake-gist";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

vi.mock("cloudflare:workers", () => ({
  env: { PUBLIC_WEB_ORIGIN: "http://localhost:4321" },
  waitUntil: () => undefined,
}));

const ALICE = 7;
const START = Date.UTC(2026, 11, 23, 1, 0, 0);
const GIST = "aaaaaaaaaaaaaaaaaaaa";
const SKETCH = "sk-aaaaaaaa";
const HTML = "<!doctype html>\n";

let sqlite: DatabaseSync;
let db: D1Database;
let objects: Map<string, string>;
let bucket: R2Bucket;
let gist: FakeGist;
let base: string;
let schedule: SyncSchedule;
/** R2 へ書いた直後に走らせる (統合の計算の間の割り込み)。 */
let afterPut: ((key: string) => Promise<void>) | null;
/** REST の応答を差し替える。 */
let restOverride: ((url: URL) => Response | null) | null;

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
       VALUES (?, ?, 'sample', 'unlisted', ?, 0, 0)`
    )
    .run(SKETCH, ALICE, GIST);
  objects = new Map();
  afterPut = null;
  bucket = {
    put: async (key: string, value: string) => {
      objects.set(key, value);
      await afterPut?.(key);
    },
    get: async (key: string) => {
      const value = objects.get(key);
      return value === undefined ? null : { text: async () => value };
    },
  } as unknown as R2Bucket;
  gist = new FakeGist(GIST);
  base = gist.tip();
  await storeRevisionIn(db, bucket, GIST, base, files({}), START - 1000);
  expect(await startSync(db, GIST, ALICE, base, START)).toBe(true);
  schedule = INITIAL_SCHEDULE;
  restOverride = null;
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(String(input));
    return url.pathname.startsWith("/gists/")
      ? (restOverride?.(url) ?? gist.rest(url, ALICE, init))
      : gist.fetcher(input, init);
  }) as typeof fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const files = (changed: Record<string, string>): SketchFiles => ({
  "index.html": HTML,
  "sketch.js": "// 0\n",
  ...changed,
});

/** エディタの保存 1 回。版の ID を返す。 */
async function save(content: SketchFiles, urgent = false): Promise<string> {
  vi.setSystemTime(Date.now() + 5000);
  const result = await pushRevisions(
    { db, bucket, clock: Date.now },
    {
      gistId: GIST,
      userId: ALICE,
      authorLogin: "alice",
      runs: [{ files: content, license: "CC BY 4.0\n" }],
      title: "sample",
      aiInvolvement: null,
      baseRevision: (await lastRevision(db, GIST))!,
      urgent,
    }
  );
  if (result.kind !== "saved") throw new Error(result.kind);
  const revision = result.revisions.at(-1)!;
  await advance(revision, content, result.committedAt);
  return revision;
}

const advance = async (
  revision: string,
  content: SketchFiles,
  committedAt: number
) =>
  setCurrentRevision(
    db,
    SKETCH,
    revision,
    null,
    Date.now(),
    await contentVerdict(content),
    { committedAt }
  );

/** 送り手を 1 回起こす。 */
async function step(): Promise<SyncOutcome> {
  const run = await runGistSync(
    {
      db,
      bucket,
      gitOrigin: "http://127.0.0.1:9",
      apiOrigin: "http://127.0.0.1:9",
      tokenFor: async () => "token",
      isGone: async () => false,
      freeze: async () => undefined,
      clock: Date.now,
      intervalMs: 1,
    },
    ALICE,
    schedule
  );
  schedule = run.schedule;
  vi.setSystemTime(Date.now() + 10);
  return run.outcome;
}

const rows = <T>(sql: string) => sqlite.prepare(sql).all() as T[];
const sketchRow = () =>
  rows<{
    current_revision: string | null;
    published_revision: string | null;
    sealed_through: number | null;
    listing_hold: string | null;
    published_listing_hold: string | null;
  }>("SELECT * FROM sketches")[0]!;
const pending = async () =>
  (
    await readOutbox(
      db,
      GIST,
      (await readSyncState(db, GIST))!.syncedRevision,
      1000
    )
  ).map((entry) => entry.revision);
const replaced = async (revision: string) =>
  (await findReplacement(db, GIST, revision))!;
const replacedAll = (revisions: string[]) =>
  Promise.all(revisions.map(replaced));

/** Gist の履歴 (新しい順) が `newest` の並びで、壊れていない。 */
function expectHistory(newest: string[]) {
  git(gist.bare, ["fsck", "--strict", "--no-dangling"]);
  expect(gist.history()).toEqual(newest);
}

/** 止まる前後で変わらないはずのもの。 */
const snapshot = async () => ({
  tip: gist.tip(),
  outbox: rows("SELECT * FROM gist_outbox ORDER BY committed_at"),
  aliases: rows("SELECT * FROM gist_revision_aliases"),
  ledger: rows("SELECT * FROM gist_revisions ORDER BY created_at, revision"),
  sketch: sketchRow(),
  synced: (await readSyncState(db, GIST))?.syncedRevision,
});

describe("競合しない外部編集", () => {
  it("別のファイルの編集・追加・削除を途中の版ごと統合し、全版を順に届ける", async () => {
    base = gist.edit({ "old.js": "// 古い\n", "keep.js": "// k\n" });
    await startSync(db, GIST, ALICE, base, START);
    const start = { "old.js": "// 古い\n", "keep.js": "// k\n" };
    const local = [
      await save(files({ ...start, "sketch.js": "// 1\n" })),
      await save(files({ ...start, "sketch.js": "// 2\n", "mine.js": "m\n" })),
      await save(files({ ...start, "sketch.js": "// 3\n", "mine.js": "n\n" })),
    ];
    const edited = gist.edit({
      "old.js": null,
      "keep.js": "// 外で直した\n",
      "theirs.js": "t\n",
    });

    expect(await step()).toEqual({
      kind: "rebased",
      gistId: GIST,
      revisions: 3,
    });
    expect(gist.tip()).toBe(edited);
    const next = await replacedAll(local);
    expect(await pending()).toEqual(next);
    expect(await step()).toMatchObject({ kind: "synced", revisions: 3 });

    expectHistory(
      [...next].reverse().concat(edited, base, gist.history().at(-1)!)
    );
    expect(next.map((sha) => gist.show(sha, "sketch.js"))).toEqual([
      "// 1\n",
      "// 2\n",
      "// 3\n",
    ]);
    for (const sha of next) {
      expect(gist.show(sha, "keep.js")).toBe("// 外で直した\n");
      expect(gist.show(sha, "theirs.js")).toBe("t\n");
      expect(gist.names(sha)).not.toContain("old.js");
      expect(gist.names(sha)).toEqual(
        expect.arrayContaining(["LICENSE", "!sample.md"])
      );
    }
    // p5stage のコピーは作者のファイルだけで、Gist と同じ中身。
    expect(await getRevision({ db, bucket }, GIST, next[2]!)).toEqual(
      files({
        "sketch.js": "// 3\n",
        "mine.js": "n\n",
        "keep.js": "// 外で直した\n",
        "theirs.js": "t\n",
      })
    );
    // 作者と時刻は旧い版のまま。
    const stamp = (sha: string) =>
      git(gist.bare, ["show", "-s", "--format=%an %ae %at", sha]).toString();
    expect(stamp(next[0]!)).toContain("alice");
    expect(Number(stamp(next[0]!).trim().split(" ").at(-1))).toBe(
      Math.floor(START / 1000) + 5
    );
  });

  it("両側が同じ内容に変えたファイルは競合にしない", async () => {
    const local = await save(files({ "sketch.js": "// 同じ\n" }));
    const edited = gist.edit({ "sketch.js": "// 同じ\n", "a.js": "a\n" });
    expect((await step()).kind).toBe("rebased");
    expect((await step()).kind).toBe("synced");
    expectHistory([await replaced(local), edited, base]);
  });

  it("急ぎの印と、続けて保存できる最後の版を引き継ぐ", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    await save(files({ "sketch.js": "// 2\n" }), true);
    gist.edit({ "a.js": "a\n" });
    await step();
    expect(
      rows<{ urgent: number }>(
        "SELECT urgent FROM gist_outbox ORDER BY committed_at"
      ).map((row) => row.urgent)
    ).toEqual([0, 1]);
    const third = await save(files({ "sketch.js": "// 3\n", "a.js": "a\n" }));
    expect((await step()).kind).toBe("synced");
    expect(gist.tip()).toBe(third);
  });
});

describe("統合せずに止める", () => {
  const conflicts: [
    string,
    Record<string, string>,
    SketchFiles[],
    Record<string, string | null>,
  ][] = [
    [
      "同じファイルの異なる編集",
      {},
      [files({ "sketch.js": "// 手元\n" })],
      { "sketch.js": "// 外\n" },
    ],
    [
      "手元で編集し、外で削除",
      { "a.js": "a\n" },
      [files({ "a.js": "手元\n" })],
      { "a.js": null },
    ],
    [
      "手元で削除し、外で編集",
      { "a.js": "a\n" },
      [files({})],
      { "a.js": "外\n" },
    ],
    [
      "同じ名前の別の中身の追加",
      {},
      [files({ "a.js": "手元\n" })],
      { "a.js": "外\n" },
    ],
    [
      "途中の版だけの競合 (最後の版では元に戻した)",
      {},
      [files({ "sketch.js": "// 途中\n" }), files({ "b.js": "b\n" })],
      { "sketch.js": "// 外\n" },
    ],
    [
      "後ろの版だけの競合",
      {},
      [files({ "b.js": "b\n" }), files({ "sketch.js": "// 後\n" })],
      { "sketch.js": "// 外\n" },
    ],
    [
      "外で index.html を消した",
      {},
      [files({ "sketch.js": "// 1\n" })],
      { "index.html": null },
    ],
  ];

  /** 止まり、Gist・控え・対応・台帳・作品が変わっていない。 */
  async function expectStopped(detail: string) {
    const before = await snapshot();
    expect(await step()).toEqual({
      kind: "stopped",
      gistId: GIST,
      reason: "diverged",
      detail,
    });
    expect(await snapshot()).toEqual(before);
    expect(await readSyncState(db, GIST)).toMatchObject({
      stopped: "diverged",
      stoppedTip: gist.tip(),
    });
    expect(gist.posts()).toBe(0);
  }

  it.each(conflicts)("%s", async (name, extra, versions, external) => {
    if (Object.keys(extra).length > 0) {
      base = gist.edit(extra);
      await startSync(db, GIST, ALICE, base, START);
    }
    for (const version of versions) await save(version);
    gist.edit(external);
    if (name.includes("index.html")) {
      const outcome = await step();
      expect(outcome).toMatchObject({ kind: "stopped", detail: "invalid" });
      expect(rows("SELECT * FROM gist_revision_aliases")).toEqual([]);
      return;
    }
    // 外部編集の先端のコピーと、手前の版のコピーは R2 にだけ書かれうる (どこからも指されない)。
    await expectStopped("conflict");
  });

  it("中身を正しく読めないファイル (UTF-8 でない・1MB 超) が外で足された", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    gist.edit({ "photo.png": new Uint8Array([0x89, 0x50, 0xff, 0xfe, 0]) });
    await expectStopped("unreadable");
    sqlite.exec("UPDATE gist_sync_state SET stopped = NULL");
    gist.edit({ "photo.png": null, "big.csv": "x".repeat(1024 * 1024 + 1) });
    await expectStopped("unreadable");
  });

  it("外で足されて 300 ファイルを超えた (一覧に載りきらない — #1192)", async () => {
    const extra = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`f${i}.js`, "// f\n"])
      );
    await save(files({ "sketch.js": "// 1\n" }));
    gist.edit(extra(299));
    await expectStopped("unreadable");
    // ちょうど 300 なら全部読めるので、統合して続ける。
    sqlite.exec("UPDATE gist_sync_state SET stopped = NULL");
    gist.edit({ "f298.js": null });
    expect((await step()).kind).toBe("rebased");
    expect((await step()).kind).toBe("synced");
    expect(gist.names(gist.tip())).toEqual(
      expect.arrayContaining(Object.keys(extra(298)))
    );
  });

  it("制御文字のあるファイルは UTF-8 として正しいので止めず、元のまま届ける (#1187)", async () => {
    const text = "\u001b[1m // \\u001b\n";
    gist.edit({ "log.js": text });
    await save(files({ "sketch.js": "// 1\n" }));
    expect((await step()).kind).toBe("rebased");
    expect((await step()).kind).toBe("synced");
    expect(gist.show(gist.tip(), "log.js")).toBe(text);
    expect(gist.show(gist.tip(), "sketch.js")).toBe("// 1\n");
  });

  it("残しているファイルは同じ中身なら通し、外で変わっていたら止める", async () => {
    const big = "x".repeat(1024 * 1024 + 1);
    base = gist.edit({ "big.csv": big });
    const { sha } = await gitObject("blob", new TextEncoder().encode(big));
    await startSync(db, GIST, ALICE, base, START, { "big.csv": sha });
    const first = await save(files({ "sketch.js": "// 1\n" }));
    gist.edit({ "a.js": "a\n" });
    expect((await step()).kind).toBe("rebased");
    expect((await step()).kind).toBe("synced");
    expect(gist.tip()).toBe(await replaced(first));
    expect(gist.show(gist.tip(), "big.csv")).toBe(big);

    const posts = gist.posts();
    await save(files({ "sketch.js": "// 2\n", "a.js": "a\n" }));
    gist.edit({ "big.csv": big + "y" });
    expect(await step()).toMatchObject({
      kind: "stopped",
      detail: "unreadable",
    });
    expect(gist.posts()).toBe(posts);
  });

  it("作者が持たない素材を外で参照した", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    gist.edit({
      "assets.json": JSON.stringify({
        version: 1,
        assets: {
          "a.png": { sha256: "a".repeat(64), size: 1, mime: "image/png" },
        },
      }),
    });
    await expectStopped("invalid");
    expect(rows("SELECT * FROM blob_refs")).toEqual([]);
  });

  it("履歴が書き換えられ、共通の編集元が無い", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    git(gist.work, ["checkout", "--quiet", "--orphan", "other"]);
    git(gist.work, ["commit", "--quiet", "-m", "rewritten"]);
    git(gist.work, ["push", "--quiet", "--force", "origin", "HEAD:main"]);
    await expectStopped("no_base");
  });

  it("上限を超えて溜まった版", async () => {
    for (let i = 0; i <= MAX_REBASE_REVISIONS; i += 1) {
      await save(files({ "sketch.js": `// ${i}\n` }));
    }
    gist.edit({ "a.js": "a\n" });
    await expectStopped("too_many");
  });
});

describe("統合の途中で動いたとき", () => {
  it("送る直前にさらに編集されたら、上書きせず新しい先端で判定し直す", async () => {
    const local = [
      await save(files({ "sketch.js": "// 1\n" })),
      await save(files({ "sketch.js": "// 2\n" })),
    ];
    const first = gist.edit({ "a.js": "a\n" });
    expect((await step()).kind).toBe("rebased");
    const middle = await replacedAll(local);
    let second = "";
    gist.beforePost = () => {
      gist.beforePost = null;
      second = gist.edit({ "b.js": "b\n" });
    };
    expect((await step()).kind).toBe("rebased");
    expect(gist.tip()).toBe(second);
    expect((await step()).kind).toBe("synced");

    // 旧い ID も 1 回目に付け直した ID も、最後の版へたどれる。
    const next = await replacedAll(local);
    expect(next).toEqual(await replacedAll(middle));
    expect(next).not.toEqual(middle);
    expectHistory([...next].reverse().concat(second, first, base));
    expect(gist.show(next[1]!, "a.js")).toBe("a\n");
    expect(gist.show(next[1]!, "b.js")).toBe("b\n");
  });

  it("さらに編集されて競合したら、付け直した版を残して止める", async () => {
    const local = await save(files({ "sketch.js": "// 1\n" }));
    gist.edit({ "a.js": "a\n" });
    await step();
    const tip = gist.edit({ "sketch.js": "// 外\n" });
    expect(await step()).toMatchObject({ kind: "stopped", detail: "conflict" });
    expect(gist.tip()).toBe(tip);
    expect(await pending()).toEqual([await replaced(local)]);
  });

  it("応答を失った後に編集されても、届いた版は重ならず ID も変わらない", async () => {
    const delivered = [
      await save(files({ "sketch.js": "// 1\n" })),
      await save(files({ "sketch.js": "// 2\n" })),
    ];
    const real = gist.fetcher;
    let lost = false;
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith("/gists/"))
        return gist.rest(url, ALICE, init);
      const response = await real(input, init);
      if (init?.method === "POST" && !lost) {
        lost = true;
        throw new TypeError("connection reset");
      }
      return response;
    }) as typeof fetch);
    expect((await step()).kind).toBe("retry");
    const rest = await save(files({ "sketch.js": "// 3\n" }));
    const edited = gist.edit({ "a.js": "a\n" });

    vi.setSystemTime(schedule.retryAt);
    expect(await step()).toMatchObject({ kind: "rebased", revisions: 1 });
    expect((await step()).kind).toBe("synced");
    expectHistory([
      await replaced(rest),
      edited,
      ...[...delivered].reverse(),
      base,
    ]);
    expect(rows("SELECT * FROM gist_revision_aliases")).toHaveLength(1);
  });

  it("付け直した版に、作者のメモも付いていく (#1566)", async () => {
    const local = await save(files({ "sketch.js": "// 1\n" }));
    expect(await writeNote(db, GIST, local, "色を変えた", 1)).toBe(true);
    gist.edit({ "a.js": "a\n" });
    expect(await step()).toMatchObject({ kind: "rebased", revisions: 1 });
    const moved = await replaced(local);
    expect(await allNotes(db, GIST)).toEqual([
      { revision: moved, note: "色を変えた" },
    ]);
    // 開いたままの画面は、旧い版の ID で送ってくる。
    expect(await writeNote(db, GIST, local, "色と形を変えた", 2)).toBe(true);
    expect(await allNotes(db, GIST)).toEqual([
      { revision: moved, note: "色と形を変えた" },
    ]);
  });

  it("控えの版が全部届いていたら、何も統合しない", async () => {
    const revision = await save(files({ "sketch.js": "// 1\n" }));
    const real = gist.fetcher;
    vi.stubGlobal("fetch", (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith("/gists/"))
        return gist.rest(url, ALICE, init);
      const response = await real(input, init);
      if (init?.method === "POST") throw new TypeError("connection reset");
      return response;
    }) as typeof fetch);
    await step();
    const edited = gist.edit({ "sketch.js": "// 外\n" });
    vi.setSystemTime(schedule.retryAt);
    expect(await step()).toMatchObject({ kind: "synced", revisions: 1 });
    expect(await pending()).toEqual([]);
    expect(rows("SELECT * FROM gist_revision_aliases")).toEqual([]);
    expectHistory([edited, revision, base]);
  });

  it("計算の間に保存が足されたら、足された版も付け直して届ける", async () => {
    const local = [await save(files({ "sketch.js": "// 1\n" }))];
    const edited = gist.edit({ "a.js": "a\n" });
    let puts = 0;
    afterPut = async () => {
      puts += 1;
      // 1 つ目は外部編集の先端、2 つ目は付け直した版。
      if (puts !== 2) return;
      afterPut = null;
      local.push(await save(files({ "sketch.js": "// 2\n" })));
    };
    expect(await step()).toMatchObject({ kind: "rebased", revisions: 2 });
    expect((await step()).kind).toBe("synced");
    expectHistory(
      [...(await replacedAll(local))].reverse().concat(edited, base)
    );
  });

  it("保存が足され続けたら、何も差し替えずに待つ", async () => {
    await save(files({ "sketch.js": "// 0a\n" }));
    const edited = gist.edit({ "a.js": "a\n" });
    let n = 0;
    let saving = false;
    afterPut = async (key) => {
      if (saving || key === revisionKey(GIST, edited)) return;
      saving = true;
      n += 1;
      await save(files({ "sketch.js": `// ${n}\n` }));
      saving = false;
    };
    expect(await step()).toMatchObject({ kind: "retry", cause: "unsettled" });
    expect(rows("SELECT * FROM gist_revision_aliases")).toEqual([]);
    expect((await pending()).length).toBe(n + 1);
    expect(gist.tip()).toBe(edited);
    afterPut = null;
    vi.setSystemTime(schedule.retryAt);
    expect(await step()).toMatchObject({ kind: "rebased", revisions: n + 1 });
  });

  it("計算の間に作品が削除されたら、何も書かない", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    const edited = gist.edit({ "a.js": "a\n" });
    let puts = 0;
    afterPut = async () => {
      puts += 1;
      if (puts === 2) await deleteSketch(db, SKETCH, ALICE, Date.now());
    };
    expect((await step()).kind).toBe("idle");
    expect(gist.tip()).toBe(edited);
    for (const table of [
      "gist_outbox",
      "gist_sync_state",
      "gist_revision_aliases",
    ])
      expect(rows(`SELECT * FROM ${table}`)).toEqual([]);
    expect(sketchRow().current_revision).toBeNull();
  });

  it("REST の一覧が先端に追い付いていなければ、止めずに待つ", async () => {
    await save(files({ "sketch.js": "// 1\n" }));
    const stale = gist.rest(
      new URL(`http://x/gists/${GIST}/commits?per_page=100&page=1`),
      ALICE
    );
    gist.edit({ "a.js": "a\n" });
    restOverride = (url) =>
      url.pathname.endsWith("/commits") ? stale.clone() : null;
    expect(await step()).toMatchObject({ kind: "retry", cause: "unsettled" });
    expect((await readSyncState(db, GIST))?.stopped).toBeNull();
    restOverride = null;
    vi.setSystemTime(schedule.retryAt);
    expect((await step()).kind).toBe("rebased");
  });

  it.each([
    [401, "signed_out"],
    [502, "retry"],
  ])("REST が %i を返したら %s にし、控えを残す", async (status, kind) => {
    const revision = await save(files({ "sketch.js": "// 1\n" }));
    gist.edit({ "a.js": "a\n" });
    restOverride = () => new Response("{}", { status });
    expect((await step()).kind).toBe(kind);
    expect((await readSyncState(db, GIST))?.stopped).toBeNull();
    expect(await pending()).toEqual([revision]);
  });
});

describe("版の ID を引く側", () => {
  it("最新と作品の顔を新しい ID へ移し、区切りの境と編集の回は変えない", async () => {
    const face = await save(files({ "sketch.js": "// 1\n" }));
    await sealEdit(db, SKETCH, Date.now());
    const hidden = await save(files({ "sketch.js": "// 2\n" }));
    const before = sketchRow();
    const sessions = rows<object>("SELECT * FROM sketch_edit_sessions");
    const edited = gist.edit({ "a.js": "a\n" });
    await step();

    const after = sketchRow();
    expect(after).toEqual({
      ...before,
      current_revision: await replaced(hidden),
      published_revision: await replaced(face),
    });
    expect(rows("SELECT * FROM sketch_edit_sessions")).toEqual(
      sessions.map((session) => ({
        ...session,
        revision: after.published_revision,
      }))
    );
    // 作者以外に並ぶのは顔まで。伏せている版は新しい ID でも出ない。
    const visible = await listRevisions(db, GIST, 50, after.sealed_through);
    expect(visible.map((entry) => entry.revision)).toEqual([
      after.published_revision,
      edited,
      base,
    ]);
  });

  it("一覧に旧い版と新しい版を二重に並べず、旧い版のコピーは残す", async () => {
    const local = [
      await save(files({ "sketch.js": "// 1\n" })),
      await save(files({ "sketch.js": "// 2\n" })),
    ];
    const edited = gist.edit({ "a.js": "a\n" });
    await step();
    const next = await replacedAll(local);
    expect(
      (await listRevisions(db, GIST, 50)).map((entry) => entry.revision)
    ).toEqual([next[1], next[0], edited, base]);
    // 提出した時の中身のまま、旧い ID で開ける。
    expect(await getRevision({ db, bucket }, GIST, local[0]!)).toEqual(
      files({ "sketch.js": "// 1\n" })
    );
  });

  it("一覧に載せない理由を、統合した中身で判定し直す", async () => {
    const plain = files({ "sketch.js": "// 1\n" });
    const { fingerprint } = await contentVerdict(plain);
    sqlite
      .prepare("UPDATE sketches SET forked_from_digest = ?")
      .run(fingerprint);
    await save(plain);
    await sealEdit(db, SKETCH, Date.now());
    expect(sketchRow().published_listing_hold).toBe("unchanged_fork");
    gist.edit({ "a.js": "let a = 1;\n" });
    await step();
    expect(sketchRow()).toMatchObject({
      listing_hold: null,
      published_listing_hold: null,
    });
  });

  it("統合した中身が派生した時点と同じになれば、一覧に載せない", async () => {
    const same = files({ "sketch.js": "// 1\n", "a.js": "let a = 1;\n" });
    sqlite
      .prepare("UPDATE sketches SET forked_from_digest = ?")
      .run((await contentVerdict(same)).fingerprint);
    await save(files({ "sketch.js": "// 1\n" }));
    expect(sketchRow().listing_hold).toBeNull();
    gist.edit({ "a.js": "let a = 1;\n" });
    await step();
    expect(sketchRow().listing_hold).toBe("unchanged_fork");
  });

  it("付け直しと行き違いで旧い ID のまま配信の版を進めても、新しい ID で書く", async () => {
    const content = files({ "sketch.js": "// 1\n" });
    const old = await save(content);
    gist.edit({ "a.js": "a\n" });
    await step();
    await advance(old, content, Date.now());
    expect(sketchRow().current_revision).toBe(await replaced(old));
  });
});
