/**
 * 止まった Gist の同期の解消 (`gist-resolve.ts`) を試す足場 (#1219)。
 *
 * 保存の経路 (`pushRevision`) と送り手 (`runGistSync`) を、実際の `git receive-pack` の裏の Gist と、
 * 実際のマイグレーションを当てた SQLite につなぐ。1 テストに 1 つ作り、終わりに `dispose` する。
 */

import type { SketchFiles } from "@p5stage/shared";
import { expect, vi } from "vitest";

import { contentVerdict } from "../../src/lib/sketches/fingerprint";
import { lastRevision, startSync } from "../../src/lib/sketches/gist-outbox";
import {
  inspectStoppedSync,
  resolveStoppedSync,
  type ResolveInput,
  type Side,
  type StoppedSync,
} from "../../src/lib/sketches/gist-resolve";
import {
  INITIAL_SCHEDULE,
  runGistSync,
  type SyncOutcome,
} from "../../src/lib/sketches/gist-sync";
import { storeRevisionIn } from "../../src/lib/sketches/publish";
import { pushRevisions } from "../../src/lib/sketches/push-save";
import { findReplacement } from "../../src/lib/sketches/revision-aliases";
import { setCurrentRevision } from "../../src/lib/sketches/store";

import { FakeGist, git } from "./fake-gist";
import { asD1, migratedSqlite } from "./sqlite-d1";

export const ALICE = 7;
export const GIST = "aaaaaaaaaaaaaaaaaaaa";
export const SKETCH = "sk-aaaaaaaaaaaaa";
const START = Date.UTC(2026, 11, 23, 1, 0, 0);

export type Choosing = Extract<StoppedSync, { kind: "choose" }>;

export const files = (changed: Record<string, string>): SketchFiles => ({
  "index.html": "<!doctype html>\n",
  "sketch.js": "// 0\n",
  ...changed,
});
export const js = (content: string) => files({ "sketch.js": content });

export const presets = (view: Choosing) =>
  Object.fromEntries(view.files.map((file) => [file.name, file.preset]));

export async function syncBench() {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  const sqlite = migratedSqlite();
  const db = asD1(sqlite);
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
  /** R2 の中身。版ごとのコピーは文字列、組 (`.pack`) はバイト列。 */
  const objects = new Map<string, string | Uint8Array>();
  const hooks: {
    /** R2 へ書いた直後に 1 回だけ走らせる (解消の計算の間の割り込み)。 */
    afterPut: (() => Promise<unknown>) | null;
  } = { afterPut: null };
  const bucket = {
    put: async (key: string, value: string | Uint8Array) => {
      objects.set(key, value);
      const hook = hooks.afterPut;
      hooks.afterPut = null;
      await hook?.();
    },
    get: async (key: string) => {
      const value = objects.get(key);
      if (value === undefined) return null;
      return {
        text: async () =>
          typeof value === "string" ? value : new TextDecoder().decode(value),
        arrayBuffer: async () =>
          typeof value === "string"
            ? new TextEncoder().encode(value).buffer
            : value.slice().buffer,
      };
    },
    delete: async (keys: string[]) => {
      for (const key of keys) objects.delete(key);
    },
  } as unknown as R2Bucket;
  const gist = new FakeGist(GIST);
  const base = gist.tip();
  await storeRevisionIn(db, bucket, GIST, base, files({}), START - 1000);
  await startSync(db, GIST, ALICE, base, START);
  vi.stubGlobal("fetch", (async (resource, init) => {
    const url = new URL(String(resource));
    return url.pathname.startsWith("/gists/")
      ? gist.rest(url, ALICE, init)
      : gist.fetcher(resource, init);
  }) as typeof fetch);

  let schedule = INITIAL_SCHEDULE;

  /** エディタの保存 1 回。版の ID を返す。 */
  async function save(content: SketchFiles): Promise<string> {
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
      }
    );
    if (result.kind !== "saved") throw new Error(result.kind);
    const revision = result.revisions.at(-1)!;
    await setCurrentRevision(
      db,
      SKETCH,
      revision,
      null,
      Date.now(),
      await contentVerdict(content),
      { committedAt: result.committedAt }
    );
    return revision;
  }

  /** 送り手を 1 回起こす。待ちが残っていれば明けるまで進める。 */
  async function step(): Promise<SyncOutcome> {
    if (schedule.retryAt > Date.now()) vi.setSystemTime(schedule.retryAt);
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

  const input: ResolveInput = {
    db,
    bucket,
    apiOrigin: "http://127.0.0.1:9",
    token: "token",
    userId: ALICE,
    gistId: GIST,
    clock: Date.now,
  };

  /** 画面を開く。選べるものがある前提。 */
  async function open(): Promise<Choosing> {
    const found = await inspectStoppedSync(input);
    if (found.kind !== "choose") throw new Error(JSON.stringify(found));
    return found;
  }

  const submit = (view: Choosing, choices: Record<string, Side>) =>
    resolveStoppedSync(input, {
      tip: view.tip,
      revision: view.revision,
      choices,
    });

  /** 選んで再開し、足した版の ID (足さなければ null) を返す。 */
  async function resolve(
    view: Choosing,
    choices: Record<string, Side>
  ): Promise<string | null> {
    const result = await submit(view, choices);
    if (result.kind !== "resolved") throw new Error(JSON.stringify(result));
    return result.added?.revision ?? null;
  }

  const rows = <T>(sql: string) => sqlite.prepare(sql).all() as T[];

  return {
    sqlite,
    db,
    objects,
    hooks,
    bucket,
    gist,
    base,
    input,
    save,
    step,
    open,
    submit,
    resolve,
    rows,
    replaced: async (revision: string) =>
      (await findReplacement(db, GIST, revision))!,
    /** 断ったときに書き換えないはずのもの全部。 */
    snapshot: () => ({
      tip: gist.tip(),
      ...Object.fromEntries(
        [
          "gist_sync_state",
          "gist_outbox",
          "gist_revision_aliases",
          "gist_revisions",
          "sketches",
          "sketch_edit_sessions",
        ].map((table) => [table, rows(`SELECT * FROM ${table}`)])
      ),
    }),
    /** Gist の履歴 (新しい順) が `newest` の並びで、壊れていない。 */
    expectHistory(newest: string[]) {
      git(gist.bare, ["fsck", "--strict", "--no-dangling"]);
      expect(gist.history()).toEqual(newest);
    },
    dispose() {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}

export type SyncBench = Awaited<ReturnType<typeof syncBench>>;
