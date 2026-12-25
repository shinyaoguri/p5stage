/**
 * まとめての保存 (#913 / ADR 0913)。
 *
 * 受け口 (`POST /api/sketches/[id]/runs`) を実物のハンドラで呼び、本物の D1 の文と Git を通して
 * 確かめる。偽物は R2 (Map) と、起こされるだけの DO。約束は次のとおり。
 *
 * - 5 秒おきに 1 時間実行した 720 版が、欠けず・重ならず・順のまま、版ごとの URL と Gist に残る
 * - R2 への書き込みは組の数だけ
 * - 途中で失敗した・断った組は、1 版も現れない
 * - 応答を失った組の送り直しは、受け取り済みの版を返し、続きだけが足される
 */

import { environmentOrigins, type SketchFiles } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lastRevision } from "../src/lib/sketches/gist-outbox";
import { encodeRunGroup, type GroupedRun } from "../src/lib/sketches/run-group";
import { listRevisions, shownAt } from "../src/lib/sketches/revision-log";
import {
  getRevision,
  RevisionReader,
} from "../src/lib/sketches/revision-store";
import { PUSH_SAVE_LIMIT } from "../src/lib/sketches/save-quota";

import {
  ALICE,
  files,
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

let bench: SyncBench;
/** 送り手を起こした呼び出し (急ぎか)。 */
let woken: boolean[];
/** R2 への書き込みのキー。 */
let puts: string[];

beforeEach(async () => {
  bench = await syncBench();
  woken = [];
  puts = [];
  const put = bench.bucket.put.bind(bench.bucket) as (
    key: string,
    value: string
  ) => Promise<R2Object>;
  Object.assign(bench.bucket, {
    put: (key: string, value: string) => {
      puts.push(key);
      return put(key, value);
    },
  });
  Object.assign(env, environmentOrigins("production"), {
    DB: bench.db,
    CONTENT: bench.bucket,
    ASSETS: { fetch: async () => new Response("CC BY 4.0\n") },
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null) }),
    },
    GIST_SYNC_QUEUE: {
      idFromName: (name: string) => name,
      get: () => ({
        wake: async (_user: number, urgent: boolean) => {
          woken.push(urgent);
          return { signedOut: false };
        },
      }),
    },
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  bench.dispose();
  for (const key of Object.keys(env)) delete env[key];
});

interface Answer {
  readonly status: number;
  readonly error?: string;
  readonly runId?: string;
  readonly currentRevision?: string;
  readonly gist?: { revision: string; committedAt: number };
  readonly revisions?: { id: string; revision: string }[];
}

let nextId = 0;
const run = (content: SketchFiles, ranAt = Date.now()): GroupedRun => {
  nextId += 1;
  const tail = nextId.toString(16).padStart(12, "0");
  return { id: `00000000-0000-4000-8000-${tail}`, files: content, ranAt };
};

async function post(
  runs: readonly GroupedRun[],
  baseRevision: string,
  urgent = false
): Promise<Answer> {
  const { POST } =
    (await import("../src/pages/api/sketches/[id]/runs")) as unknown as {
      POST: APIRoute;
    };
  const url = new URL(
    `/api/sketches/${SKETCH}/runs`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const response = (await POST({
    request: new Request(url, {
      method: "POST",
      headers: { Origin: url.origin, "Content-Type": "application/json" },
      body: JSON.stringify(
        encodeRunGroup(baseRevision, runs, urgent, Date.now())
      ),
    }),
    url,
    params: { id: SKETCH },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  return {
    status: response.status,
    ...((await response.json()) as Omit<Answer, "status">),
  };
}

const source = () => ({ db: bench.db, bucket: bench.bucket });
/** 台帳の版 (古い順)。同期を始めた版は除く。 */
const ledger = () =>
  bench
    .rows<{ revision: string }>(
      "SELECT revision FROM gist_revisions ORDER BY created_at, revision"
    )
    .map((row) => row.revision)
    .filter((revision) => revision !== bench.base);
const sketch = () =>
  bench.rows<{ current_revision: string; published_revision: string | null }>(
    "SELECT current_revision, published_revision FROM sketches"
  )[0]!;

describe("1 時間の制作", () => {
  it("5 秒おきの 720 版が、30 秒ごとの組で欠けずに残り、Gist にも同じ順で届く", async () => {
    const start = Date.now();
    const contents = Array.from({ length: 720 }, (_, n) =>
      // 値の調整と、元へ戻す往復を混ぜる。
      js(`circle(${n % 3 === 2 ? 0 : n}, 10, 20);\n`)
    );
    const saved: string[] = [];
    let base = bench.base;
    for (let from = 0; from < contents.length; from += 6) {
      const group = contents
        .slice(from, from + 6)
        .map((content, index) => run(content, start + (from + index) * 5000));
      vi.setSystemTime(start + (from + 6) * 5000);
      const answer = await post(group, base);
      expect(answer.status).toBe(200);
      expect(answer.revisions?.map((entry) => entry.id)).toEqual(
        group.map((entry) => entry.id)
      );
      saved.push(...answer.revisions!.map((entry) => entry.revision));
      base = answer.gist!.revision;
    }

    expect(new Set(saved).size).toBe(720);
    expect(ledger()).toEqual(saved);
    expect(sketch().current_revision).toBe(saved.at(-1));
    // 版ごとの置き方なら 720 回。
    expect(puts).toHaveLength(120);

    // どの版から開いても、その版の中身が出る (組の先頭・途中・最後)。
    for (const n of [0, 1, 5, 6, 359, 714, 719]) {
      expect(await getRevision(source(), GIST, saved[n]!)).toEqual(contents[n]);
    }
    const reader = new RevisionReader(source(), GIST);
    for (const [n, revision] of saved.entries()) {
      expect(await reader.read(revision)).toEqual(contents[n]);
    }

    // 履歴の時刻は、届いた時刻ではなく実行した時刻。並びは実行した順。
    const listed = await listRevisions(bench.db, GIST, 720);
    expect(listed.map((entry) => entry.revision)).toEqual([...saved].reverse());
    expect(listed.map(shownAt).reverse()).toEqual(
      contents.map((_, n) => start + n * 5000)
    );

    while ((await bench.step()).kind === "synced");
    bench.expectHistory([...saved].reverse().concat(bench.base));
  }, 60_000);

  it("素材の参照の行は、組み合わせが変わらない限り増えない", async () => {
    const digest = "d".repeat(64);
    bench.sqlite
      .prepare(
        "INSERT INTO blobs (sha256, size, mime, created_at) VALUES (?, 1, 'image/png', 0)"
      )
      .run(digest);
    bench.sqlite
      .prepare(
        "INSERT INTO user_blobs (user_id, sha256, created_at) VALUES (?, ?, 0)"
      )
      .run(ALICE, digest);
    const manifest = JSON.stringify({
      version: 1,
      assets: {
        "a.png": { sha256: digest, size: 1, mime: "image/png" },
      },
    });
    const answer = await post(
      [1, 2, 3].map((n) =>
        run(files({ "sketch.js": `// ${n}\n`, "assets.json": manifest }))
      ),
      bench.base
    );
    expect(answer.status).toBe(200);
    const refs = bench.rows<{ revision: string }>(
      "SELECT revision FROM blob_refs"
    );
    expect(refs).toEqual([{ revision: answer.revisions![0]!.revision }]);
  });
});

describe("受け取らない組", () => {
  /** 断った後に、前と何も変わっていないこと。 */
  async function unchanged(attempt: () => Promise<Answer>): Promise<Answer> {
    const before = bench.snapshot();
    const answer = await attempt();
    expect(bench.snapshot()).toEqual(before);
    return answer;
  }

  it("1 版でも中身を受け取れなければ全部を断り、どの版かを返す", async () => {
    const empty = run(files({ "empty.js": "" }));
    const answer = await unchanged(() =>
      post([run(js("// 1\n")), empty, run(js("// 3\n"))], bench.base)
    );
    expect(answer).toMatchObject({
      status: 400,
      error: "empty_file",
      runId: empty.id,
    });
    expect(puts).toEqual([]);
  });

  it("持っていない素材を指す版も、どの版かを返して断る", async () => {
    const manifest = JSON.stringify({
      version: 1,
      assets: {
        "a.png": { sha256: "e".repeat(64), size: 1, mime: "image/png" },
      },
    });
    const stolen = run(files({ "assets.json": manifest }));
    const answer = await unchanged(() =>
      post([run(js("// 1\n")), stolen], bench.base)
    );
    expect(answer).toMatchObject({
      status: 400,
      error: "unknown_asset",
      runId: stolen.id,
    });
  });

  it("編集元が最後の版でなければ、今の版を返して断る", async () => {
    const other = await bench.save(js("// 別のタブ\n"));
    const answer = await unchanged(() =>
      post([run(js("// 1\n")), run(js("// 2\n"))], bench.base)
    );
    expect(answer).toMatchObject({
      status: 409,
      error: "revision_conflict",
      currentRevision: other,
    });
  });

  it("書いている間に別のタブが先に保存したら、台帳にも一覧にも現れない", async () => {
    bench.hooks.afterPut = () => bench.save(js("// 別のタブ\n"));
    const answer = await post(
      [run(js("// 1\n")), run(js("// 2\n"))],
      bench.base
    );
    const other = await lastRevision(bench.db, GIST);
    expect(answer).toMatchObject({ status: 409, currentRevision: other });
    expect(ledger()).toEqual([other]);
  });

  it("R2 か D1 への書き込みが途中で失敗したら、1 版も現れず、送り直せば全部入る", async () => {
    const runs = [run(js("// 1\n")), run(js("// 2\n")), run(js("// 3\n"))];

    const put = bench.bucket.put;
    Object.assign(bench.bucket, {
      put: async () => {
        throw new Error("R2 が応えない");
      },
    });
    expect(await unchanged(() => post(runs, bench.base))).toMatchObject({
      status: 503,
    });
    Object.assign(bench.bucket, { put });

    // 3 つ目の版の行だけが書けない。
    bench.sqlite.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON gist_outbox
        WHEN (SELECT COUNT(*) FROM gist_outbox) = 2
       BEGIN SELECT RAISE(ABORT, 'D1 の不調'); END`
    );
    expect(await unchanged(() => post(runs, bench.base))).toMatchObject({
      status: 503,
    });
    bench.sqlite.exec("DROP TRIGGER broken");

    const answer = await post(runs, bench.base);
    expect(answer.status).toBe(200);
    expect(ledger()).toEqual(answer.revisions!.map((entry) => entry.revision));
  });

  it("同期を始めていない作品は、1 版ずつの保存に任せる", async () => {
    bench.sqlite.exec("DELETE FROM gist_sync_state");
    const answer = await unchanged(() => post([run(js("// 1\n"))], bench.base));
    expect(answer).toMatchObject({ status: 409, error: "batch_unavailable" });
  });

  it("保存の上限は版の数で数え、入りきらない組は全部を断る", async () => {
    bench.sqlite
      .prepare(
        "INSERT INTO gist_save_slots (user_id, saved_at, route, versions) VALUES (?, ?, 'push', ?)"
      )
      .run(ALICE, Date.now(), PUSH_SAVE_LIMIT - 2);
    const runs = [run(js("// 1\n")), run(js("// 2\n")), run(js("// 3\n"))];
    const answer = await unchanged(() => post(runs, bench.base));
    expect(answer).toMatchObject({ status: 429, error: "save_rate_limit" });
    expect((await post(runs.slice(0, 2), bench.base)).status).toBe(200);
  });
});

describe("送り直し", () => {
  it("応答だけが失われた組は、前にできた版を返して増やさない", async () => {
    const runs = [run(js("// 1\n")), run(js("// 2\n"))];
    const first = await post(runs, bench.base);
    vi.setSystemTime(Date.now() + 5000);
    const again = await post(runs, bench.base);
    expect(again.status).toBe(200);
    expect(again.revisions).toEqual(first.revisions);
    expect(again.gist).toMatchObject({ revision: first.gist!.revision });
    expect(ledger()).toHaveLength(2);
  });

  it("後ろに版が足された送り直しは、受け取り済みの分だけを返し、残りは続きから送れる", async () => {
    const runs = [run(js("// 1\n")), run(js("// 2\n")), run(js("// 3\n"))];
    const first = await post(runs.slice(0, 2), bench.base);
    const again = await post(runs, bench.base);
    expect(again.revisions).toEqual(first.revisions);
    const rest = await post(runs.slice(2), again.gist!.revision);
    expect(rest.status).toBe(200);
    expect(ledger()).toEqual([
      ...first.revisions!.map((entry) => entry.revision),
      rest.gist!.revision,
    ]);
  });
});

describe("置き方と送り方", () => {
  it("1 版だけの組は、今までと同じ版ごとのコピーに置く", async () => {
    const answer = await post([run(js("// 1\n"))], bench.base, true);
    expect(puts).toEqual([`gists/${GIST}/${answer.gist!.revision}.json`]);
    expect(woken).toEqual([true]);
  });

  it("続けて届いた保存の版は、前の組の版より後ろに並ぶ", async () => {
    const group = Array.from({ length: 32 }, (_, n) => run(js(`// ${n}\n`)));
    // 時計が進まないうちに 3 つ届く。
    const a = await post(group.slice(0, 16), bench.base);
    const b = await post(group.slice(16), a.gist!.revision);
    const c = await post([run(js("// 最後\n"))], b.gist!.revision);
    const expected = [a, b, c].flatMap((answer) =>
      answer.revisions!.map((entry) => entry.revision)
    );
    expect(ledger()).toEqual(expected);
    expect(sketch().current_revision).toBe(expected.at(-1));
  });

  it("壊れた組の版は、別の中身ではなく「無い」と答える", async () => {
    const answer = await post(
      [run(js("// 1\n")), run(js("// 2\n"))],
      bench.base
    );
    const [first, last] = answer.revisions!;
    const key = `gists/${GIST}/${last!.revision}.pack`;
    const packed = bench.objects.get(key) as Uint8Array;
    bench.objects.set(key, packed.subarray(0, packed.length >> 1));
    expect(await getRevision(source(), GIST, first!.revision)).toBeNull();
    expect(await getRevision(source(), GIST, last!.revision)).toBeNull();
  });
});
