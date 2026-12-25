/**
 * 応答だけが失われた保存の送り直し (#1228 / ADR 1228)。
 *
 * 保存のエンドポイント (`PUT /api/sketches/[id]/files`) を実物のハンドラで呼び、同じ `saveId` の
 * 保存が何度来ても版が 1 つだけになることを、2 つの経路 (Gist へ後から送る / GitHub へ直接書く) で
 * 確かめる。受け取っていない保存・ID の無い保存は、今までどおり競合として断る。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lastRevision } from "../src/lib/sketches/gist-outbox";
import { readSaveId } from "../src/lib/sketches/save-receipts";

import {
  ALICE,
  GIST,
  js,
  SKETCH,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "http://127.0.0.1:9", web: "", git: "" }),
  currentSession: async () => ({
    user: { id: ALICE, login: "alice", avatarUrl: null },
    token: "token",
  }),
}));

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

let bench: SyncBench;
/** 作者の送り手を起こした回数。 */
let woken: number;

beforeEach(async () => {
  bench = await syncBench();
  woken = 0;
  Object.assign(env, environmentOrigins("production"), {
    DB: bench.db,
    CONTENT: bench.bucket,
    // LICENSE の本文は静的アセットから読む。
    ASSETS: { fetch: async () => new Response("CC BY 4.0\n") },
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null) }),
    },
    GIST_SYNC_QUEUE: {
      idFromName: (name: string) => name,
      get: () => ({
        wake: async () => {
          woken += 1;
          return { signedOut: false };
        },
      }),
    },
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  bench.dispose();
  for (const key of Object.keys(env)) delete env[key];
});

interface Answer {
  readonly status: number;
  readonly error?: string;
  readonly currentRevision?: string;
  readonly gist?: { revision: string; committedAt: number | null };
}

async function put(
  code: string,
  baseRevision: string,
  saveId?: string
): Promise<Answer> {
  vi.setSystemTime(Date.now() + 1000);
  const { PUT } =
    (await import("../src/pages/api/sketches/[id]/files")) as unknown as {
      PUT: APIRoute;
    };
  const url = new URL(
    `/api/sketches/${SKETCH}/files`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const response = (await PUT({
    request: new Request(url, {
      method: "PUT",
      headers: { Origin: url.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ files: js(code), baseRevision, saveId }),
    }),
    url,
    params: { id: SKETCH },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  return {
    status: response.status,
    ...((await response.json()) as Omit<Answer, "status">),
  };
}

const count = (table: string) =>
  Number(bench.rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n);

const savedIds = () =>
  bench
    .rows<{ save_id: string }>(
      "SELECT save_id FROM gist_revisions WHERE save_id IS NOT NULL ORDER BY created_at"
    )
    .map((row) => row.save_id);

const currentRevision = () =>
  bench.rows<{ current_revision: string }>(
    "SELECT current_revision FROM sketches"
  )[0]?.current_revision;

describe("readSaveId", () => {
  it("UUID だけを受け、無い・形の違う ID は無いものとして扱う", () => {
    expect(readSaveId({ saveId: FIRST })).toBe(FIRST);
    for (const body of [
      null,
      "x",
      {},
      { saveId: 1 },
      { saveId: "" },
      { saveId: `${FIRST}x` },
      { saveId: "x".repeat(10_000) },
    ]) {
      expect(readSaveId(body)).toBeNull();
    }
  });
});

describe("Gist へ後から送る経路", () => {
  it("同じ ID の送り直しには前にできた版を返し、版も保存の数も増やさない", async () => {
    const first = await put("// 1\n", bench.base, FIRST);
    expect(first.status).toBe(200);
    const slots = count("gist_save_slots");

    const again = await put("// 1\n", bench.base, FIRST);

    expect(again).toMatchObject({ status: 200, gist: first.gist });
    expect(count("gist_outbox")).toBe(1);
    expect(count("gist_save_slots")).toBe(slots);
    expect(savedIds()).toEqual([FIRST]);
    // 返した版を編集元にして、続きの版をそのまま送れる。
    expect((await put("// 2\n", again.gist!.revision, SECOND)).status).toBe(
      200
    );
  });

  it("同じ ID の保存が同時に 2 つ来ても、版は 1 つで、両方が同じ版を受け取る", async () => {
    const answers = await Promise.all([
      put("// 1\n", bench.base, FIRST),
      put("// 1\n", bench.base, FIRST),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(answers[0]?.gist?.revision).toBe(answers[1]?.gist?.revision);
    expect(count("gist_outbox")).toBe(1);
  });

  it("配信へ載せる前に途中で終わっていた保存は、送り直しが配信と送り手をやり直す", async () => {
    const { gist } = await put("// 1\n", bench.base, FIRST);
    bench.sqlite
      .prepare("UPDATE sketches SET current_revision = ?")
      .run(bench.base);
    woken = 0;

    await put("// 1\n", bench.base, FIRST);

    expect(currentRevision()).toBe(gist?.revision);
    expect(woken).toBe(1);
  });

  it("続きの版まで受け取った後の送り直しは、配信を前の版へ戻さない", async () => {
    const first = await put("// 1\n", bench.base, FIRST);
    const second = await put("// 2\n", first.gist!.revision, SECOND);

    const again = await put("// 1\n", bench.base, FIRST);

    expect(again).toMatchObject({ status: 200, gist: first.gist });
    expect(currentRevision()).toBe(second.gist?.revision);
    expect(await lastRevision(bench.db, GIST)).toBe(second.gist?.revision);
  });

  it("受け取っていない ID・ID の無い保存は競合として断り、ID も残さない", async () => {
    const first = await put("// 1\n", bench.base);
    for (const saveId of [SECOND, undefined, "壊れた ID"]) {
      expect(await put("// x\n", bench.base, saveId)).toMatchObject({
        status: 409,
        error: "revision_conflict",
        currentRevision: first.gist?.revision,
      });
    }
    expect(savedIds()).toEqual([]);
    expect(count("gist_outbox")).toBe(1);
  });

  it("外部編集の上へ付け直した後も、受け取ったときの版を返す", async () => {
    const first = await put("// 1\n", bench.base, FIRST);
    // GitHub で別のファイルを足す。送り手は受け取った版を、その編集の上に付け直して送る。
    bench.gist.edit({ "extra.js": "// extra\n" });
    await bench.step();
    const latest = await lastRevision(bench.db, GIST);
    expect(latest).not.toBe(first.gist?.revision);

    // 付け直した版を渡すと、エディタの次の保存が extra.js を消してしまう。
    expect(await put("// 1\n", bench.base, FIRST)).toMatchObject({
      status: 200,
      gist: { revision: first.gist?.revision },
    });
  });
});

describe("GitHub へ直接書く経路", () => {
  beforeEach(() => {
    bench.sqlite.exec("DELETE FROM gist_sync_state");
    const read = globalThis.fetch;
    vi.stubGlobal("fetch", (async (resource, init) => {
      if (init?.method === "PATCH") {
        const { files } = JSON.parse(String(init.body)) as {
          files: Record<string, { content: string } | null>;
        };
        bench.gist.edit(
          Object.fromEntries(
            Object.entries(files).map(([name, file]) => [
              name,
              file === null ? null : file.content,
            ])
          )
        );
      }
      return read(resource, init);
    }) as typeof fetch);
  });

  it("同じ ID の送り直しには前にできた版を返し、Gist に版を足さない", async () => {
    const first = await put("// 1\n", bench.base, FIRST);
    expect(first.status).toBe(200);
    expect(bench.gist.tip()).toBe(first.gist?.revision);
    const slots = count("gist_save_slots");

    const again = await put("// 1\n", bench.base, FIRST);

    expect(again).toMatchObject({
      status: 200,
      gist: { revision: first.gist?.revision },
    });
    expect(bench.gist.history()).toHaveLength(2);
    expect(count("gist_save_slots")).toBe(slots);
    expect((await put("// 2\n", again.gist!.revision, SECOND)).status).toBe(
      200
    );
  });

  it("受け取っていない ID は競合として断る", async () => {
    const first = await put("// 1\n", bench.base, FIRST);
    expect(await put("// x\n", bench.base, SECOND)).toMatchObject({
      status: 409,
      currentRevision: first.gist?.revision,
    });
  });
});
