/**
 * N より古い版を作者の Gist から取る経路 (#701 / ADR 0109 決定 3)。
 *
 * GitHub と Worker のキャッシュは偽物にし、D1 は Node 同梱の SQLite に実際のマイグレーションを
 * すべて当てて本物の文を流す (`gist-blobs.test.ts` と同じ形)。約束は次のとおり。
 *
 * - 一覧に無い SHA・作品の顔より新しい SHA では GitHub の中身の API を呼ばない
 * - 一度取った版と一覧のページは、2 回目から GitHub へ行かない
 * - 取れないとき (Gist の消失・障害・レート制限) は `unavailable` で、最新を代わりに出さない
 * - レート制限の間はこの経路から GitHub へ送らない
 * - 凍結した作品・顔の無い作品は GitHub へ行かない
 * - 作者も所有せず `gist_blobs` にも無いアセットを参照する版は開かない
 * - 台帳の窓 (最新 N 版) から Gist の一覧へ、境目で重複なく続く
 * - Gist へ後から送る作品 (#1014) でも、Gist が遅れて崩れない (#1015): 一覧のキャッシュの
 *   世代は Gist に届いた先端で、まだ届いていない版の下からは作品の顔の下から続ける
 * - 作品の顔がまだ Gist に届いていなくても (#1173)、古い版は途切れず、伏せた版は出ない
 * - 競合の解消で版の ID が変わっても、旧い ID の顔から古い版を辿れる
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { environmentOrigins, type SketchFiles } from "@p5stage/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GistError, type GistContent } from "../src/lib/github/gist";
import type {
  GistCommit,
  GistCommitPage,
} from "../src/lib/github/gist-history";
import {
  historySubject,
  listOlderRevisions,
  MAX_FETCH_PAGES,
  openGistRevision,
  type HistorySubject,
  LEDGER_COMPLETE_SINCE,
  type OlderRevisionsDeps,
} from "../src/lib/sketches/older-revisions";
import { readHiddenSessions } from "../src/lib/sketches/hidden-sessions";
import { recordRevisionAlias } from "../src/lib/sketches/revision-aliases";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import {
  RECENT_RETENTION_LIMIT,
  RECENT_RETENTION_MS,
  REVISION_RETENTION,
} from "../src/lib/sketches/revision-view";
import type { Sketch } from "../src/lib/sketches/sketch";

const { env } = vi.hoisted(() => ({
  env: {} as Record<string, string>,
}));
vi.mock("cloudflare:workers", () => ({ env }));

/** この Worker の設定を入れ替える。環境ごとの接続先は、作品と Gist の照合 (ADR 1148) も見る。 */
function runAs(name: "local" | "production" | "beta"): void {
  for (const key of Object.keys(env)) delete env[key];
  if (name === "local") {
    env.PUBLIC_WEB_ORIGIN = "http://localhost:4321";
    return;
  }
  Object.assign(env, environmentOrigins(name));
  if (name === "beta") {
    Object.assign(env, {
      P5STAGE_ENVIRONMENT: name,
      GITHUB_CLIENT_ID: "dummy",
      GITHUB_CLIENT_SECRET: "dummy",
      PUBLIC_STATS_ORIGIN: "",
      PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
    });
  }
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
    run: () => {
      const info = sqlite.prepare(sql).run(...args);
      return Promise.resolve({
        success: true,
        meta: { changes: Number(info.changes) },
      });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: Statement[]) =>
      Promise.resolve(
        statements.map(({ sql, args }) => sqlite.prepare(sql).run(...args))
      ),
  } as unknown as D1Database;
}

/** Worker のキャッシュの偽物 (期限は見ない)。 */
function fakeCache(): Cache & { readonly storedKeys: () => string[] } {
  const store = new Map<string, string>();
  return {
    match: (request: RequestInfo | URL) => {
      const body = store.get(new Request(request).url);
      return Promise.resolve(
        body === undefined ? undefined : new Response(body)
      );
    },
    put: async (request: RequestInfo | URL, response: Response) => {
      store.set(new Request(request).url, await response.text());
    },
    delete: (request: RequestInfo | URL) =>
      Promise.resolve(store.delete(new Request(request).url)),
    storedKeys: () => [...store.keys()],
  } as unknown as Cache & { readonly storedKeys: () => string[] };
}

const OWNER = 7;
const GIST = "a".repeat(32);
const NOW = 1_800_000_000_000;
const CAT = "a".repeat(64);

let sqlite: DatabaseSync;
let db: D1Database;
let cache: ReturnType<typeof fakeCache>;
let clock: number;

/** 偽の GitHub。Gist の履歴 (新しい順) と、版ごとの中身を持つ。 */
interface FakeGitHub {
  history: GistCommit[];
  files: Map<string, SketchFiles>;
  listCalls: number[];
  fetchCalls: string[];
  failList: GistError | null;
  failFetch: GistError | null;
}

let github: FakeGitHub;

function deps(): OlderRevisionsDeps {
  return {
    db,
    cache,
    listCommits: (_gistId, page): Promise<GistCommitPage> => {
      github.listCalls.push(page);
      if (github.failList !== null) return Promise.reject(github.failList);
      const commits = github.history.slice((page - 1) * 100, page * 100);
      return Promise.resolve({ commits, hasNext: commits.length >= 100 });
    },
    fetchRevision: (_gistId, revision): Promise<GistContent> => {
      github.fetchCalls.push(revision);
      if (github.failFetch !== null) return Promise.reject(github.failFetch);
      const files = github.files.get(revision);
      if (files === undefined) {
        return Promise.reject(new GistError("not_found", "無い"));
      }
      return Promise.resolve({
        id: GIST,
        url: "",
        revision,
        committedAt: null,
        files,
        truncated: [],
        truncatedBlobs: {},
        fileListIncomplete: false,
        description: "",
        ownerId: OWNER,
        isPublic: false,
        license: null,
        titleFiles: [],
      });
    },
    now: () => clock,
  };
}

/** 直近の編集 (24 時間 — #914) に入らない時刻。 */
const OLD = NOW - 2 * RECENT_RETENTION_MS;

/** `rev<n>` を新しい順に count 個 (rev0 が最新で、`newest` に載った)。 */
function revisions(count: number, newest = NOW): GistCommit[] {
  return Array.from({ length: count }, (_, index) => ({
    revision: `rev${index}`,
    committedAt: newest - index * 1000,
  }));
}

function sketch(overrides: Partial<Sketch> = {}): Sketch {
  return {
    id: "AbCdEfGhIjKlMnOp",
    ownerId: OWNER,
    gistId: GIST,
    title: "波紋",
    description: "",
    visibility: "public",
    // 台帳が最初の版から揃っているとは言えない作品 (`LEDGER_COMPLETE_SINCE` より前)。
    createdAt: 0,
    updatedAt: NOW,
    currentRevision: "rev0",
    publishedRevision: "rev0",
    sealedThrough: NOW,
    revisionEtag: null,
    revisionCheckedAt: NOW,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId: null,
    forkedFromRevision: null,
    thumbnailRevision: null,
    thumbnailLayout: null,
    motionThumbnail: null,
    publishedThumbnailRevision: null,
    publishedThumbnailLayout: null,
    publishedMotionThumbnail: null,
    gistPublic: false,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: null,
    ...overrides,
  };
}

function subjectOf(overrides: Partial<Sketch> = {}): HistorySubject {
  const subject = historySubject(sketch(overrides), null);
  if (subject === null) throw new Error("subject が作れない");
  return subject;
}

/** 台帳に版を載せる (新しい順の配列を、古い方から時刻を振って)。 */
function recordLedger(list: readonly GistCommit[]): void {
  for (const commit of list) {
    sqlite
      .prepare(
        "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
      )
      .run(GIST, commit.revision, commit.committedAt);
  }
}

/** Gist へ後から送る作品にする (#1014)。`synced` は Gist に届いた先端。 */
function startSyncing(synced: string): void {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (?, 'alice', NULL, 0, 0)`
    )
    .run(OWNER);
  sqlite
    .prepare(
      `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
       VALUES (?, ?, ?, 0)`
    )
    .run(GIST, OWNER, synced);
}

/** 控えに版を積む (`parent` の子)。 */
function addPending(revision: string, parent: string): void {
  sqlite
    .prepare(
      `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
       VALUES (?, ?, ?, 'alice', 0, '{"files":{},"kept":{}}')`
    )
    .run(GIST, revision, parent);
}

/** 版が Gist に届いた (先端を進め、控えから消す — `completeSync` の結果と同じ形)。 */
function deliver(revision: string): void {
  sqlite
    .prepare(`UPDATE gist_sync_state SET synced_revision = ? WHERE gist_id = ?`)
    .run(revision, GIST);
  sqlite
    .prepare(`DELETE FROM gist_outbox WHERE gist_id = ? AND revision = ?`)
    .run(GIST, revision);
}

function manifestFiles(sha256: string): SketchFiles {
  return {
    "sketch.js": "// cat",
    "assets.json": JSON.stringify({
      version: 1,
      assets: { "cat.png": { sha256, size: 1, mime: "image/png" } },
    }),
  };
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    "INSERT INTO users(id,login,created_at,updated_at) VALUES(7,'author',0,0)"
  );
  sqlite
    .prepare(
      "INSERT INTO sketches(id,owner_id,gist_id,title,visibility,created_at,updated_at) VALUES (?,7,?,'test','public',0,0)"
    )
    .run(sketch().id, GIST);
  cache = fakeCache();
  runAs("local");
  clock = NOW;
  github = {
    history: revisions(5),
    files: new Map([["rev3", { "sketch.js": "// rev3" }]]),
    listCalls: [],
    fetchCalls: [],
    failList: null,
    failFetch: null,
  };
});

describe("historySubject", () => {
  it("凍結した作品は GitHub へ行かない (Gist がもう無い)", () => {
    expect(historySubject(sketch({ gistDeletedAt: NOW }), null)).toBeNull();
  });

  it("作品の顔が無い (一度も区切りが付いていない) 作品は並べない", () => {
    expect(
      historySubject(sketch({ publishedRevision: null }), null)
    ).toBeNull();
  });

  it("Gist の付いていない作品は履歴を持たない", () => {
    expect(historySubject(sketch({ gistId: null }), null)).toBeNull();
  });

  it("錨は作品の顔、一覧の世代は作者の最新", () => {
    expect(
      historySubject(
        sketch({ currentRevision: "rev0", publishedRevision: "rev2" }),
        null
      )
    ).toEqual({
      gistId: GIST,
      ownerId: OWNER,
      id: sketch().id,
      generation: "rev0",
      anchor: "rev2",
      hidden: null,
    });
  });
});

describe("openGistRevision", () => {
  it("一覧に載っている古い版を Gist から開く", async () => {
    const opened = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(opened).toEqual({
      kind: "ready",
      files: { "sketch.js": "// rev3" },
      entry: { revision: "rev3", createdAt: NOW - 3000 },
    });
  });

  it("一覧に無い SHA では GitHub の中身の API を呼ばない", async () => {
    const opened = await openGistRevision(deps(), subjectOf(), "deadbeef");
    expect(opened).toEqual({ kind: "absent" });
    expect(github.fetchCalls).toEqual([]);
  });

  it("作品の顔より新しい SHA (伏せている版) は開かない", async () => {
    const opened = await openGistRevision(
      deps(),
      subjectOf({ publishedRevision: "rev2" }),
      "rev1"
    );
    expect(opened).toEqual({ kind: "absent" });
    expect(github.fetchCalls).toEqual([]);
  });

  it("別環境の作品にはキャッシュ済みの過去版も返さない", async () => {
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
    sqlite.exec("UPDATE sketches SET gist_environment='dev'");
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "unavailable"
    );
    expect(github.fetchCalls).toEqual(["rev3"]);
  });

  it("2 回目は一覧も中身もキャッシュから引き、GitHub へ行かない", async () => {
    await openGistRevision(deps(), subjectOf(), "rev3");
    const before = {
      list: github.listCalls.length,
      fetch: github.fetchCalls.length,
    };

    const again = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(again.kind).toBe("ready");
    expect(github.listCalls.length).toBe(before.list);
    expect(github.fetchCalls.length).toBe(before.fetch);
  });

  it("作者が保存して世代が変わったら、一覧を取り直す", async () => {
    await openGistRevision(deps(), subjectOf(), "rev3");
    github.history = [
      { revision: "new", committedAt: NOW + 1000 },
      ...github.history,
    ];
    const calls = github.listCalls.length;

    const opened = await openGistRevision(
      deps(),
      subjectOf({ currentRevision: "new" }),
      "rev3"
    );
    expect(opened.kind).toBe("ready");
    expect(github.listCalls.length).toBe(calls + 1);
  });

  it("GitHub の障害なら unavailable (最新を代わりに出さない)", async () => {
    github.failList = new GistError("api", "障害");
    const opened = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(opened).toEqual({
      kind: "unavailable",
      reason: "GitHub から中身を取得できませんでした",
    });
    expect(github.fetchCalls).toEqual([]);
  });

  it("Gist が無い (一覧が 404) なら、台帳に無い版は無い版と同じ", async () => {
    github.failList = new GistError("not_found", "Gist が見つかりません");
    expect(await openGistRevision(deps(), subjectOf(), "rev3")).toEqual({
      kind: "absent",
    });
    expect(github.fetchCalls).toEqual([]);
  });

  it("一覧に載っていた版の中身が 404 なら unavailable (無い版とは言わない)", async () => {
    github.files.delete("rev3");
    expect(await openGistRevision(deps(), subjectOf(), "rev3")).toEqual({
      kind: "unavailable",
      reason: "GitHub から中身を取得できませんでした",
    });
  });

  it("中身の取得に失敗したら unavailable で、壊れたコピーをキャッシュに置かない", async () => {
    github.failFetch = new GistError("api", "障害");
    const opened = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(opened.kind).toBe("unavailable");
    expect(
      cache.storedKeys().some((key) => key.includes("/files-exact/"))
    ).toBe(false);
  });

  it("レート制限に当たったら、明けるまでこの経路から GitHub へ送らない", async () => {
    github.failList = new GistError("rate_limit", "制限中", 120);
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "unavailable"
    );
    expect(github.listCalls).toEqual([1]);

    github.failList = null;
    clock = NOW + 60_000;
    const during = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(during).toEqual({
      kind: "unavailable",
      reason: "混み合っています。少し時間をおいて開き直してください",
    });
    expect(github.listCalls).toEqual([1]);

    clock = NOW + 121_000;
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
  });

  it("ほかの環境が置いた制限の印・一覧・中身を読まない (#1232)", async () => {
    runAs("beta");
    github.failList = new GistError("rate_limit", "制限中", 120);
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "unavailable"
    );
    expect(github.listCalls).toEqual([1]);

    // Beta が制限に当たった印は、本番を止めない。
    runAs("production");
    github.failList = null;
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
    expect(github.listCalls).toEqual([1, 1]);
    expect(github.fetchCalls).toEqual(["rev3"]);

    // 同じ Gist を扱うが版が違うので、本番が置いた写しは読まずに取り直す。
    runAs("beta");
    clock = NOW + 121_000;
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
    expect(github.listCalls).toEqual([1, 1, 1]);
    expect(github.fetchCalls).toEqual(["rev3", "rev3"]);
  });

  it("作者も所有せず gist_blobs にも無いアセットを参照する版は開かない", async () => {
    github.files.set("rev3", manifestFiles(CAT));
    const opened = await openGistRevision(deps(), subjectOf(), "rev3");
    expect(opened).toEqual({
      kind: "unavailable",
      reason: "所有していないアセットを参照しています",
    });
    expect(
      cache.storedKeys().some((key) => key.includes("/files-exact/"))
    ).toBe(false);
  });

  it("所有を手放したアセットでも、この Gist が参照したことがあれば開く", async () => {
    github.files.set("rev3", manifestFiles(CAT));
    sqlite
      .prepare("INSERT INTO gist_blobs (gist_id, sha256) VALUES (?, ?)")
      .run(GIST, CAT);
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
  });

  it("作者が今も所有しているアセットなら開く", async () => {
    github.files.set("rev3", manifestFiles(CAT));
    // 所有の行は利用者と実体を指す (外部キー)。
    sqlite.exec("PRAGMA foreign_keys = OFF");
    sqlite
      .prepare(
        "INSERT INTO user_blobs (user_id, sha256, created_at) VALUES (?, ?, 0)"
      )
      .run(OWNER, CAT);
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
  });

  it("1 回に取りに行くページは上限まで。続きは次の要求がキャッシュの先から辿る", async () => {
    const pages = MAX_FETCH_PAGES + 5;
    github.history = revisions(pages * 100);
    const deep = `rev${pages * 100 - 1}`;
    github.files.set(deep, { "sketch.js": "// deep" });

    const first = await openGistRevision(deps(), subjectOf(), deep);
    expect(first.kind).toBe("unavailable");
    expect(github.listCalls.length).toBe(MAX_FETCH_PAGES);

    const second = await openGistRevision(deps(), subjectOf(), deep);
    expect(second.kind).toBe("ready");
    expect(github.listCalls.length).toBe(pages);
  });
});

describe("listOlderRevisions", () => {
  it("台帳の窓 (N 版ちょうど) を使い切ったら、窓の最古の下から Gist の一覧へ続ける", async () => {
    github.history = revisions(REVISION_RETENTION + 3);
    // 台帳には新しい方から N 版だけ (片付けた後の形)。
    recordLedger(github.history.slice(0, REVISION_RETENTION));

    const before = `rev${REVISION_RETENTION - 2}`;
    const list = await listOlderRevisions(deps(), sketch(), GIST, before, 10);
    expect(list.kind === "ok" && list.entries.map((e) => e.revision)).toEqual([
      `rev${REVISION_RETENTION - 1}`,
      `rev${REVISION_RETENTION}`,
      `rev${REVISION_RETENTION + 1}`,
      `rev${REVISION_RETENTION + 2}`,
    ]);
    // 窓の分は p5stage のコピー、その先は Gist (作品ページの帯の言い方が分かれる — #702)。
    expect(list.kind === "ok" && list.entries.map((e) => e.source)).toEqual([
      "copy",
      "gist",
      "gist",
      "gist",
    ]);
    expect(list.kind === "ok" && list.more).toBe(false);
  });

  it("窓の外に残っている止めた版があっても、窓の境目から Gist へ続ける (飛ばさない)", async () => {
    github.history = revisions(REVISION_RETENTION + 3, OLD);
    recordLedger(github.history.slice(0, REVISION_RETENTION));
    // 窓より古いが止めているので台帳に残っている版。
    recordLedger([github.history[REVISION_RETENTION + 2] as GistCommit]);

    const last = `rev${REVISION_RETENTION - 1}`;
    const list = await listOlderRevisions(deps(), sketch(), GIST, last, 10);
    expect(list.kind === "ok" && list.entries.map((e) => e.revision)).toEqual([
      `rev${REVISION_RETENTION}`,
      `rev${REVISION_RETENTION + 1}`,
      `rev${REVISION_RETENTION + 2}`,
    ]);
  });

  it("窓の中で埋まれば GitHub へ行かない", async () => {
    recordLedger(revisions(5));
    const list = await listOlderRevisions(deps(), sketch(), GIST, "rev0", 2);
    expect(list).toEqual({
      kind: "ok",
      entries: [
        { revision: "rev1", createdAt: NOW - 1000, source: "copy" },
        { revision: "rev2", createdAt: NOW - 2000, source: "copy" },
      ],
      more: true,
    });
    expect(github.listCalls).toEqual([]);
  });

  it("区切りより後の版は窓からも Gist からも並べない", async () => {
    github.history = revisions(5);
    recordLedger(github.history);
    // rev0, rev1 は編集の回の途中 (顔は rev2)。
    const list = await listOlderRevisions(
      deps(),
      sketch({ publishedRevision: "rev2", sealedThrough: NOW - 2000 }),
      GIST,
      null,
      10
    );
    expect(list.kind === "ok" && list.entries.map((e) => e.revision)).toEqual([
      "rev2",
      "rev3",
      "rev4",
    ]);
  });

  it("凍結した作品は窓の分だけで、GitHub へ行かない", async () => {
    recordLedger(revisions(3));
    const list = await listOlderRevisions(
      deps(),
      sketch({ gistDeletedAt: NOW }),
      GIST,
      "rev1",
      10
    );
    expect(list).toEqual({
      kind: "ok",
      entries: [{ revision: "rev2", createdAt: NOW - 2000, source: "copy" }],
      more: false,
    });
    expect(github.listCalls).toEqual([]);
  });

  it("Gist から取れなくても窓の分は返し、続きがあることにしておく", async () => {
    recordLedger(revisions(3));
    github.failList = new GistError("api", "障害");
    const list = await listOlderRevisions(deps(), sketch(), GIST, "rev1", 10);
    expect(list).toEqual({
      kind: "ok",
      entries: [{ revision: "rev2", createdAt: NOW - 2000, source: "copy" }],
      more: true,
    });
  });

  it("Gist が無ければ、窓の分で一覧を終える", async () => {
    recordLedger(revisions(3));
    github.failList = new GistError("not_found", "Gist が見つかりません");
    const list = await listOlderRevisions(deps(), sketch(), GIST, "rev1", 10);
    expect(list).toEqual({
      kind: "ok",
      entries: [{ revision: "rev2", createdAt: NOW - 2000, source: "copy" }],
      more: false,
    });
  });

  it("窓の分も無く Gist から取れなければ unavailable", async () => {
    recordLedger(revisions(3));
    github.failList = new GistError("api", "障害");
    const list = await listOlderRevisions(deps(), sketch(), GIST, "rev2", 10);
    expect(list.kind).toBe("unavailable");
  });
});

describe("直近の編集を手元からたどる (#914 / ADR 0914)", () => {
  /** 新しい作品 (台帳が最初の版から揃っている)。 */
  const fresh = (overrides: Partial<Sketch> = {}) =>
    sketch({ createdAt: LEDGER_COMPLETE_SINCE, ...overrides });

  /** 片付けた版の月の印。片付けは消す版と同じ batch で必ず残す。 */
  function markCleaned(): void {
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO gist_save_months (gist_id, month, last_saved_at) VALUES (?, '2027-01', 0)"
      )
      .run(GIST);
  }

  /** 左端の先を取り続けて、最初の版まで辿る。 */
  async function walkBack(of: Sketch, from: string | null, limit: number) {
    const seen: { revision: string; source: string }[] = [];
    let before = from;
    for (;;) {
      const list = await listOlderRevisions(deps(), of, GIST, before, limit);
      if (list.kind !== "ok") throw new Error(list.reason);
      seen.push(...list.entries);
      if (!list.more || list.entries.length === 0) return seen;
      before = list.entries.at(-1)?.revision ?? null;
    }
  }

  it("1 時間に 720 版を残した直後は、最初の版まで GitHub へ行かずに並べる", async () => {
    const history = revisions(720);
    recordLedger(history);
    github.failList = new GistError("api", "障害");

    const seen = await walkBack(fresh(), "rev0", 100);
    expect(seen.map((entry) => entry.revision)).toEqual(
      history.slice(1).map((commit) => commit.revision)
    );
    expect(new Set(seen.map((entry) => entry.source))).toEqual(
      new Set(["copy"])
    );
    expect(github.listCalls).toEqual([]);
  });

  it("台帳が揃っているか分からない古い作品は、最初の版の先を Gist で確かめる", async () => {
    github.history = [
      ...revisions(3),
      { revision: "before-import", committedAt: OLD },
    ];
    recordLedger(github.history.slice(0, 3));
    const seen = await walkBack(sketch(), "rev0", 100);
    expect(seen.map((entry) => entry.revision)).toEqual([
      "rev1",
      "rev2",
      "before-import",
    ]);
  });

  it("片付いた版がある作品は、窓の先を Gist から続ける", async () => {
    github.history = revisions(REVISION_RETENTION + 3, OLD);
    recordLedger(github.history.slice(0, REVISION_RETENTION));
    markCleaned();
    const seen = await walkBack(fresh(), "rev0", 100);
    expect(seen).toHaveLength(REVISION_RETENTION + 2);
    expect(seen.at(-1)).toMatchObject({
      revision: `rev${REVISION_RETENTION + 2}`,
      source: "gist",
    });
  });

  it("片付けが来る前でも、窓より古い版は飛ばさずに Gist から続ける", async () => {
    // 24 時間を過ぎた 130 版。台帳にはまだ全部ある。
    github.history = revisions(130, OLD);
    recordLedger(github.history);
    const seen = await walkBack(fresh(), "rev0", 50);
    expect(seen.map((entry) => entry.revision)).toEqual(
      github.history.slice(1).map((commit) => commit.revision)
    );
    expect(seen[REVISION_RETENTION - 2]?.source).toBe("copy");
    expect(seen[REVISION_RETENTION - 1]?.source).toBe("gist");
  });

  it("上限を超える編集でも、境目で欠落・重複・逆転が無い", async () => {
    github.history = revisions(RECENT_RETENTION_LIMIT + 60);
    recordLedger(github.history);
    const seen = await walkBack(fresh(), "rev0", 100);
    expect(seen.map((entry) => entry.revision)).toEqual(
      github.history.slice(1).map((commit) => commit.revision)
    );
    expect(seen.filter((entry) => entry.source === "copy")).toHaveLength(
      RECENT_RETENTION_LIMIT - 1
    );
  });

  it("編集の回の途中の版は、直近の編集でも作者以外に並べない", async () => {
    github.history = revisions(400);
    recordLedger(github.history);
    const seen = await walkBack(
      fresh({ publishedRevision: "rev300", sealedThrough: NOW - 300_000 }),
      null,
      100
    );
    expect(seen.map((entry) => entry.revision)).toEqual(
      github.history.slice(300).map((commit) => commit.revision)
    );
  });

  it("片付けと一覧がどの順に来ても、本当の履歴と同じ並びになる", async () => {
    let state = 914;
    const pick = (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
    const bucket = { delete: () => Promise.resolve() } as unknown as R2Bucket;
    for (let round = 0; round < 40; round += 1) {
      sqlite.exec("DELETE FROM gist_revisions; DELETE FROM gist_save_months");
      cache = fakeCache();
      // 2 日にわたる編集。まとまって実行した所と、間の空いた所がある。
      let at = NOW;
      github.history = Array.from({ length: 1 + pick(500) }, (_, index) => {
        at -= pick(12) === 0 ? pick(6 * 60 * 60 * 1000) : 1 + pick(5000);
        return { revision: `rev${index}`, committedAt: at };
      });
      recordLedger(github.history);
      const pinned = `rev${pick(github.history.length)}`;
      sqlite
        .prepare(
          "UPDATE sketches SET current_revision = 'rev0', published_revision = ?"
        )
        .run(pinned);

      const cron = NOW + pick(2 * RECENT_RETENTION_MS);
      await retainRevisions(db, bucket, cron);
      clock = cron + pick(RECENT_RETENTION_MS);
      const seen = await walkBack(fresh(), "rev0", 1 + pick(100));
      expect(seen.map((entry) => entry.revision)).toEqual(
        github.history.slice(1).map((commit) => commit.revision)
      );
    }
  });
});

describe("同じ作品を大勢が遡る (#1551)", () => {
  /** 台帳の窓を読んだ回数を数える。 */
  function counted(): { deps: OlderRevisionsDeps; reads: () => number } {
    let reads = 0;
    const base = deps();
    return {
      deps: {
        ...base,
        db: {
          ...base.db,
          prepare: (sql: string) => {
            if (sql.includes("AS place")) reads += 1;
            return db.prepare(sql);
          },
        } as D1Database,
      },
      reads: () => reads,
    };
  }

  const names = async (
    from: OlderRevisionsDeps,
    before: string | null,
    overrides: Partial<Sketch> = {}
  ) => {
    const list = await listOlderRevisions(
      from,
      sketch(overrides),
      GIST,
      before,
      2
    );
    if (list.kind !== "ok") throw new Error(list.reason);
    return list.entries.map((entry) => entry.revision);
  };

  it("どの位置から遡っても、台帳の窓は 1 回しか読まない", async () => {
    recordLedger(revisions(10));
    const { deps: from, reads } = counted();
    expect(
      await Promise.all([names(from, "rev0"), names(from, "rev2")])
    ).toEqual([
      ["rev1", "rev2"],
      ["rev3", "rev4"],
    ]);
    expect(await names(from, "rev4")).toEqual(["rev5", "rev6"]);
    expect(reads()).toBe(1);
  });

  it("保存で増えた版は、共有している間でもすぐ入る", async () => {
    recordLedger(revisions(5));
    const { deps: from } = counted();
    expect(await names(from, null)).toEqual(["rev0", "rev1"]);

    recordLedger([{ revision: "new", committedAt: NOW + 1000 }]);
    expect(
      await names(from, null, {
        currentRevision: "new",
        publishedRevision: "new",
        sealedThrough: NOW + 1000,
      })
    ).toEqual(["new", "rev0"]);
  });

  it("編集中の版を見せるかは、共有している間も要求ごとに決める", async () => {
    recordLedger(revisions(5));
    const { deps: from, reads } = counted();
    // ライブ中は途中の版まで並び、終われば区切りまでに戻る。
    const live = { liveSince: NOW, sealedThrough: NOW - 2000 };
    expect(await names(from, null, live)).toEqual(["rev0", "rev1"]);
    expect(await names(from, null, { ...live, liveSince: null })).toEqual([
      "rev2",
      "rev3",
    ]);
    expect(reads()).toBe(1);
  });
});

describe("Gist へ後から送る作品 (#1015)", () => {
  it("一覧のキャッシュの世代は Gist に届いた先端で、保存で作者の最新が進んでも取り直さない", async () => {
    startSyncing("rev0");
    await openGistRevision(deps(), subjectOf(), "rev3");
    const calls = github.listCalls.length;

    // 作者が保存した (Gist にはまだ無い)。
    addPending("draft1", "rev0");
    const opened = await openGistRevision(
      deps(),
      subjectOf({ currentRevision: "draft1" }),
      "rev3"
    );
    expect(opened.kind).toBe("ready");
    expect(github.listCalls.length).toBe(calls);
  });

  it("届く前の一覧がキャッシュにあっても、届いて顔が進めば古い版を並べ開ける", async () => {
    // 作者が draft1 を保存した直後 (Gist は rev0 まで)。誰かが古い版を開いて一覧が残る。
    startSyncing("rev0");
    addPending("draft1", "rev0");
    const lagging = subjectOf({ currentRevision: "draft1" });
    expect((await openGistRevision(deps(), lagging, "rev3")).kind).toBe(
      "ready"
    );

    // draft1 が届き、作品の顔になった。作者は手を止めていて、最新の版は変わらない。
    github.history = [
      { revision: "draft1", committedAt: NOW + 1000 },
      ...github.history,
    ];
    deliver("draft1");
    const arrived = subjectOf({
      currentRevision: "draft1",
      publishedRevision: "draft1",
    });

    const opened = await openGistRevision(deps(), arrived, "rev3");
    expect(opened.kind).toBe("ready");
    const list = await listOlderRevisions(
      deps(),
      sketch({ currentRevision: "draft1", publishedRevision: "draft1" }),
      GIST,
      null,
      10
    );
    expect(list.kind === "ok" && list.entries.map((e) => e.revision)).toEqual([
      "rev0",
      "rev1",
      "rev2",
      "rev3",
      "rev4",
    ]);
  });

  it("同期していない Gist の世代は今までどおり作者の最新 (sync: の鍵を使わない)", async () => {
    await openGistRevision(deps(), subjectOf(), "rev3");
    expect(cache.storedKeys().some((key) => key.includes("sync%3A"))).toBe(
      false
    );
    startSyncing("rev0");
    await openGistRevision(deps(), subjectOf(), "rev3");
    expect(cache.storedKeys().some((key) => key.includes("sync%3Arev0"))).toBe(
      true
    );
  });

  it("窓が届いていない版で埋まったら、作品の顔の下から Gist の一覧へ続ける", async () => {
    // Gist は rev0 まで (顔も rev0)。その後の N 版がまだ控えにあり、台帳の窓を埋めている。
    startSyncing("rev0");
    let parent = "rev0";
    const drafts: GistCommit[] = [];
    for (let index = 1; index <= REVISION_RETENTION; index += 1) {
      const revision = `draft${index}`;
      addPending(revision, parent);
      parent = revision;
      drafts.unshift({ revision, committedAt: NOW + index * 1000 });
    }
    recordLedger(drafts);

    // ライブ中ではない閲覧者 (窓の版は区切りより後なので並ばない)。
    const list = await listOlderRevisions(
      deps(),
      sketch({ currentRevision: `draft${REVISION_RETENTION}` }),
      GIST,
      null,
      10
    );
    expect(list.kind === "ok" && list.entries.map((e) => e.revision)).toEqual([
      "rev1",
      "rev2",
      "rev3",
      "rev4",
    ]);

    // 作者がもう 1 版書き、draft1 が窓から外れた。draft1 を before に持っていた閲覧者も同じ。
    const newest = `draft${REVISION_RETENTION + 1}`;
    addPending(newest, `draft${REVISION_RETENTION}`);
    recordLedger([
      { revision: newest, committedAt: NOW + (REVISION_RETENTION + 1) * 1000 },
    ]);
    const outside = await listOlderRevisions(
      deps(),
      sketch({ currentRevision: newest }),
      GIST,
      "draft1",
      10
    );
    expect(
      outside.kind === "ok" && outside.entries.map((e) => e.revision)
    ).toEqual(["rev1", "rev2", "rev3", "rev4"]);
  });

  it("控えにも Gist の一覧にも無い before は、今までどおり何も並べない", async () => {
    startSyncing("rev0");
    const list = await listOlderRevisions(
      deps(),
      sketch(),
      GIST,
      "unknown",
      10
    );
    expect(list).toEqual({ kind: "ok", entries: [], more: false });
  });
});

describe("作品の顔がまだ Gist に届いていない (#1173)", () => {
  /** 未同期の版 `draft1`…`draft<count>` を控えと台帳に積む (`draft1` が最古)。 */
  function saveDrafts(count: number): void {
    let parent = "rev0";
    for (let index = 1; index <= count; index += 1) {
      const revision = `draft${index}`;
      addPending(revision, parent);
      recordLedger([{ revision, committedAt: NOW + index * 1000 }]);
      parent = revision;
    }
  }
  /** `draft<sealed>` で区切り、作者は `draft<latest>` まで書いた。 */
  const sealedAt = (sealed: number, latest = sealed) =>
    sketch({
      currentRevision: `draft${latest}`,
      publishedRevision: `draft${sealed}`,
      sealedThrough: NOW + sealed * 1000,
    });
  const names = (list: Awaited<ReturnType<typeof listOlderRevisions>>) =>
    list.kind === "ok" ? list.entries.map((entry) => entry.revision) : list;

  it("窓より古い版は、Gist に届いた先端から並べる", async () => {
    startSyncing("rev0");
    saveDrafts(2);
    // 台帳には未同期の 2 版だけ (rev0 より前はコピーを持っていない)。
    const list = await listOlderRevisions(
      deps(),
      sealedAt(2),
      GIST,
      "draft2",
      10
    );
    expect(names(list)).toEqual([
      "draft1",
      "rev0",
      "rev1",
      "rev2",
      "rev3",
      "rev4",
    ]);
  });

  it("台帳に無い古い版を開ける", async () => {
    startSyncing("rev0");
    saveDrafts(1);
    const subject = historySubject(sealedAt(1), null);
    if (subject === null) throw new Error("subject が作れない");
    expect((await openGistRevision(deps(), subject, "rev3")).kind).toBe(
      "ready"
    );
  });

  it("Gist が外で進んでいても、届いた先端より新しいコミットは並べず開かない", async () => {
    startSyncing("rev0");
    saveDrafts(1);
    github.history = [
      { revision: "outside", committedAt: NOW + 500 },
      ...github.history,
    ];
    github.files.set("outside", { "sketch.js": "// outside" });
    const subject = historySubject(sealedAt(1), null);
    if (subject === null) throw new Error("subject が作れない");
    expect((await openGistRevision(deps(), subject, "outside")).kind).toBe(
      "absent"
    );
    const list = await listOlderRevisions(
      deps(),
      sealedAt(1),
      GIST,
      "draft1",
      2
    );
    expect(names(list)).toEqual(["rev0", "rev1"]);
  });

  it("窓に入らない未同期の版は台帳から並べ、尽きたら Gist の一覧へ続ける", async () => {
    startSyncing("rev0");
    saveDrafts(REVISION_RETENTION + 3);
    const face = sealedAt(REVISION_RETENTION + 3);
    // 窓は draft4 まで。3 版が窓の外に残る。
    const first = await listOlderRevisions(deps(), face, GIST, "draft5", 3);
    expect(first).toMatchObject({ kind: "ok", more: true });
    expect(names(first)).toEqual(["draft4", "draft3", "draft2"]);
    const next = await listOlderRevisions(deps(), face, GIST, "draft2", 3);
    expect(names(next)).toEqual(["draft1", "rev0", "rev1"]);
    if (next.kind !== "ok") throw new Error("取れない");
    expect(next.entries.map((entry) => entry.source)).toEqual([
      "copy",
      "gist",
      "gist",
    ]);
  });

  it("区切りより後の未同期の版は、窓の外からも並べない", async () => {
    startSyncing("rev0");
    saveDrafts(REVISION_RETENTION + 3);
    // draft1 で区切り、作者は続けて書いている。窓は伏せた版だけで埋まる。
    const list = await listOlderRevisions(
      deps(),
      sealedAt(1, REVISION_RETENTION + 3),
      GIST,
      null,
      3
    );
    expect(names(list)).toEqual(["draft1", "rev0", "rev1"]);
  });

  it("競合の解消で顔の版が付け直されても、旧い ID の顔から古い版を並べて開ける", async () => {
    startSyncing("rev0");
    recordLedger([{ revision: "draft1", committedAt: NOW + 1000 }]);
    // draft1 を rebased1 に、さらに rebased2 に付け直し、それが Gist に届いた。
    await db.batch([
      recordRevisionAlias(db, GIST, "draft1", "rebased1"),
      recordRevisionAlias(db, GIST, "rebased1", "rebased2"),
    ]);
    github.history = [
      { revision: "later", committedAt: NOW + 3000 },
      { revision: "rebased2", committedAt: NOW + 2000 },
      ...github.history,
    ];
    deliver("later");
    const subject = historySubject(sealedAt(1), null);
    if (subject === null) throw new Error("subject が作れない");
    expect((await openGistRevision(deps(), subject, "rev3")).kind).toBe(
      "ready"
    );
    // 付け直した後に書かれた版は、顔より新しいので出さない。
    expect((await openGistRevision(deps(), subject, "later")).kind).toBe(
      "absent"
    );
    const list = await listOlderRevisions(
      deps(),
      sealedAt(1),
      GIST,
      "rebased1",
      2
    );
    expect(names(list)).toEqual(["rev0", "rev1"]);
  });

  it("旧い ID から続きを取りに来ても、付け直した未同期の版の下から並べる (#1183)", async () => {
    // draft1〜3 を、外部編集 outside の上へ同じ時刻で付け直した。どれもまだ届いていない。
    startSyncing("outside");
    let parent = "outside";
    for (const index of [1, 2, 3]) {
      const committedAt = NOW + index * 1000;
      const [old, rebased] = [`draft${index}`, `rebased${index}`];
      recordLedger([
        { revision: old, committedAt },
        { revision: rebased, committedAt },
      ]);
      addPending(rebased, parent);
      await db.batch([recordRevisionAlias(db, GIST, old, rebased)]);
      parent = rebased;
    }
    github.history = [
      { revision: "outside", committedAt: NOW + 500 },
      ...github.history,
    ];
    const face = {
      ...sealedAt(3),
      currentRevision: "rebased3",
      publishedRevision: "rebased3",
    };
    const list = await listOlderRevisions(deps(), face, GIST, "draft3", 4);
    expect(names(list)).toEqual(["rebased2", "rebased1", "outside", "rev0"]);
  });
});

describe("引っ込めた回 (#1499)", () => {
  const HOUR = 3_600_000;

  /** 回を古い順に書く。`end` は回の終わりの版の番号 (`rev<n>`)。 */
  function recordSessions(
    list: readonly { readonly end: number; readonly hidden: boolean }[]
  ): void {
    let after: number | null = null;
    list.forEach(({ end, hidden }, index) => {
      const through = NOW - end * 1000;
      sqlite
        .prepare(
          `INSERT INTO sketch_edit_sessions
             (sketch_id, seq, revision, sealed_after, sealed_through, hidden_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          sketch().id,
          index + 1,
          `rev${end}`,
          after,
          through,
          hidden ? 1 : null
        );
      after = through;
    });
  }

  async function listed(before: string | null, limit = 100) {
    const result = await listOlderRevisions(
      deps(),
      sketch(),
      GIST,
      before,
      limit
    );
    if (result.kind !== "ok") throw new Error(result.reason);
    return result.entries.map((entry) => entry.revision);
  }

  it("台帳の窓の中からも、Gist の一覧からも並べない", async () => {
    github.history = revisions(12);
    recordLedger(github.history.slice(0, 5));
    // rev11..rev8 / rev7..rev6 (伏せる) / rev5..rev3 (伏せる) / rev2..rev0
    recordSessions([
      { end: 8, hidden: false },
      { end: 6, hidden: true },
      { end: 3, hidden: true },
      { end: 0, hidden: false },
    ]);
    expect(await listed(null)).toEqual([
      "rev0",
      "rev1",
      "rev2",
      "rev8",
      "rev9",
      "rev10",
      "rev11",
    ]);
  });

  it("コミット時刻が台帳の時刻とずれていても、一覧の中の位置で伏せる", async () => {
    // 遅れてまとめて届いた: どの版も回の境より後の時刻のコミットになっている。
    github.history = revisions(8).map((commit) => ({
      ...commit,
      committedAt: NOW + HOUR,
    }));
    recordSessions([
      { end: 5, hidden: false },
      { end: 2, hidden: true },
      { end: 0, hidden: false },
    ]);
    expect(await listed(null)).toEqual(["rev1", "rev5", "rev6", "rev7"]);
  });

  it("引っ込めた回の版は中身を取りに行かず、無い版と同じに答える", async () => {
    recordSessions([
      { end: 2, hidden: true },
      { end: 0, hidden: false },
    ]);
    const hidden = await readHiddenSessions(db, sketch());
    const subject = historySubject(sketch(), hidden);
    if (subject === null) throw new Error("subject が作れない");
    expect(await openGistRevision(deps(), subject, "rev3")).toEqual({
      kind: "absent",
    });
    expect(github.fetchCalls).toEqual([]);
    // 作者本人には伏せない。
    expect((await openGistRevision(deps(), subjectOf(), "rev3")).kind).toBe(
      "ready"
    );
  });

  it("引っ込めた回の終わりがページをまたいでいれば、続きを読んでから答える", async () => {
    github.history = revisions(250);
    recordSessions([
      { end: 220, hidden: false },
      { end: 10, hidden: true },
      { end: 0, hidden: false },
    ]);
    expect(await listed("rev8", 3)).toEqual(["rev9", "rev220", "rev221"]);
    expect(github.listCalls).toEqual([1, 2, 3]);
  });
});
