/**
 * Gist に届いていない版を、消さずに残し、作者がまとめて取り出せる (#1226 / ADR 0153・1170 の追記)。
 *
 * - ZIP は届いていない版だけを、保存した順に、時刻が分かる形で全部入れる
 * - 読めない版は飛ばし、どれが欠けたかを一覧に残す
 * - 多ければ分けて渡す。番号は通し
 * - 作者以外には無いと答え、取り出しても控えも同期も変わらない
 * - 30 日を過ぎても消さない。日次の Cron は数えてログに残すだけで、古い版の片付けと素材の回収は
 *   控えの版とその素材に触れない。何日たっても、作者が戻れば全部が順に Gist へ届く
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  markOrphanBlobs,
  recordBlob,
  recordRefs,
} from "../src/lib/assets/store";
import { countLongUnsynced, stopSync } from "../src/lib/sketches/gist-outbox";
import {
  LONG_UNSYNCED_AGE_MS,
  wakeStalledSyncs,
} from "../src/lib/sketches/gist-sync-queue";
import {
  PENDING_ARCHIVE_REVISIONS,
  pendingParts,
} from "../src/lib/sketches/pending-archive";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import { revisionKey } from "../src/lib/sketches/revision-store";
import { REVISION_RETENTION } from "../src/lib/sketches/revision-view";

import { collect, readZip } from "./helpers/read-zip";
import {
  ALICE,
  GIST,
  js,
  SKETCH,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

const env = vi.hoisted((): Record<string, unknown> => ({}));
const viewer = vi.hoisted((): { id: number | null } => ({ id: null }));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () =>
    viewer.id === null
      ? null
      : {
          user: { id: viewer.id, login: "viewer", avatarUrl: null },
          token: "token",
        },
}));

const DAY = 24 * 60 * 60_000;
const decoder = new TextDecoder();

let bench: SyncBench;
let logs: string[];

beforeEach(async () => {
  bench = await syncBench();
  viewer.id = ALICE;
  logs = [];
  Object.assign(env, environmentOrigins("production"), {
    DB: bench.db,
    CONTENT: bench.bucket,
  });
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    logs.push(line);
  });
});
afterEach(() => {
  bench.dispose();
  for (const key of Object.keys(env)) delete env[key];
});

async function request(
  query = "",
  { id = SKETCH, origin }: { id?: string; origin?: string } = {}
): Promise<Response> {
  const { GET } =
    (await import("../src/pages/api/sketches/[id]/archive/pending")) as unknown as {
      GET: APIRoute;
    };
  const url = new URL(
    `/api/sketches/${id}/archive/pending${query}`,
    origin ?? String(env.PUBLIC_WEB_ORIGIN)
  );
  return (await GET({
    request: new Request(url),
    url,
    params: { id },
  } as unknown as Parameters<APIRoute>[0])) as Response;
}

/** ZIP を展開し、名前 (最上位のフォルダを除く) → 中身と時刻にする。 */
async function unzip(response: Response) {
  expect(response.status).toBe(200);
  const entries = readZip(await collect(response.body!));
  const files = new Map(
    entries.map((entry) => [
      entry.name.slice(entry.name.indexOf("/") + 1),
      { text: decoder.decode(entry.data), time: entry.unixTime },
    ])
  );
  const rows = files
    .get("versions.tsv")!
    .text.trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"));
  return {
    root: new Set(entries.map((entry) => entry.name.split("/")[0])),
    files,
    rows,
  };
}

/** 版を続けて保存する。版の ID と時刻を返す。 */
async function saveMany(count: number) {
  const saved: { revision: string; at: number; code: string }[] = [];
  for (let i = 1; i <= count; i += 1) {
    const code = `// 版 ${i}\n`;
    saved.push({ revision: await bench.save(js(code)), at: Date.now(), code });
  }
  return saved;
}

/** 控えの行だけを直に足す (多くの版を要る試験で、保存の経路を通さない)。 */
function fillOutbox(count: number, at = Date.now()) {
  const insert = bench.sqlite.prepare(
    `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
     VALUES (?, ?, ?, 'alice', ?, '{}')`
  );
  let parent = bench.base;
  for (let i = 1; i <= count; i += 1) {
    const revision = i.toString(16).padStart(40, "0");
    insert.run(GIST, revision, parent, at);
    bench.objects.set(
      revisionKey(GIST, revision),
      JSON.stringify(js(`// ${i}\n`))
    );
    parent = revision;
  }
}

describe("GET /api/sketches/[id]/archive/pending", () => {
  it("届いていない版だけを、保存した順に全文と時刻つきで入れる", async () => {
    await saveMany(1);
    expect((await bench.step()).kind).toBe("synced");
    const saved = await saveMany(3);

    const response = await request();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    const { root, files, rows } = await unzip(response);
    expect([...root]).toEqual(["sample-未同期の版"]);
    expect(
      rows.map(([number, time, revision, , state]) => [
        number,
        time,
        revision,
        state,
      ])
    ).toEqual(
      saved.map(({ revision, at }, i) => [
        String(i + 1),
        new Date(at).toISOString(),
        revision,
        "ok",
      ])
    );
    const folders = rows.map((row) => row[3]!);
    expect(folders).toEqual([...folders].sort());
    expect(folders[0]).toMatch(/^0001_\d{8}T\d{6}Z_[0-9a-f]{7}$/);
    for (const [i, { at, code }] of saved.entries()) {
      expect(files.get(`${folders[i]}/sketch.js`)).toEqual({
        text: code,
        time: Math.floor(at / 1000),
      });
      expect(files.has(`${folders[i]}/index.html`)).toBe(true);
    }
    expect(files.size).toBe(3 * 2 + 2);
    expect(files.get("README.txt")!.text).toContain(
      "読めなかった版はありません"
    );
  });

  it("英語の画面から取り出したら、説明も英語にする (#1312)", async () => {
    await saveMany(1);
    const { root, files } = await unzip(await request("?part=1&lang=en"));
    expect([...root]).toEqual(["sample-unsynced"]);
    for (const name of ["README.txt", "versions.tsv"])
      expect(files.get(name)!.text).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
  });

  it("時刻が同じでも、逆でも、保存した順に並べる", async () => {
    const saved = await saveMany(3);
    const set = bench.sqlite.prepare(
      "UPDATE gist_outbox SET committed_at = ? WHERE revision = ?"
    );
    set.run(3000, saved[0]!.revision);
    set.run(1000, saved[1]!.revision);
    set.run(1000, saved[2]!.revision);
    const { rows } = await unzip(await request());
    expect(rows.map((row) => row[2])).toEqual(saved.map((s) => s.revision));
  });

  it("コピーが無い・壊れている・読み出しに失敗した版を飛ばし、どれが欠けたかを残す", async () => {
    const saved = await saveMany(4);
    const key = (i: number) => revisionKey(GIST, saved[i]!.revision);
    bench.objects.delete(key(0));
    bench.objects.set(key(1), "{");
    const get = bench.bucket.get.bind(bench.bucket);
    env.CONTENT = {
      get: async (name: string) => {
        if (name === key(2)) throw new Error("R2 の不調");
        return get(name);
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { files, rows } = await unzip(await request());
    expect(rows.map((row) => row[2])).toEqual(saved.map((s) => s.revision));
    expect(rows.map((row) => row[4])).toEqual([
      "読めない (コピーが無いか壊れている)",
      "読めない (コピーが無いか壊れている)",
      "読めない (一時的な失敗。取り出し直すと読めることがある)",
      "ok",
    ]);
    expect(files.get(`${rows[3]![3]}/sketch.js`)?.text).toBe(saved[3]!.code);
    expect(files.get("README.txt")!.text).toContain(
      "4 版のうち 3 版は読めなかった"
    );
  });

  it("届いた先端につながらない版も落とさず、後ろに付ける", async () => {
    const saved = await saveMany(3);
    bench.sqlite
      .prepare("UPDATE gist_outbox SET parent = ? WHERE revision = ?")
      .run("f".repeat(40), saved[1]!.revision);
    const { rows } = await unzip(await request());
    expect(rows.map((row) => row[2])).toEqual(saved.map((s) => s.revision));
  });

  it("200 版までは 1 つ、201 版からは分け、番号は通しにする", async () => {
    fillOutbox(PENDING_ARCHIVE_REVISIONS);
    const whole = await unzip(await request("?part=1"));
    expect(whole.rows).toHaveLength(PENDING_ARCHIVE_REVISIONS);
    expect((await request("?part=2")).status).toBe(404);

    bench.sqlite.prepare("DELETE FROM gist_outbox").run();
    fillOutbox(PENDING_ARCHIVE_REVISIONS + 1);
    const first = await unzip(await request("?part=1"));
    const second = await unzip(await request("?part=2"));
    expect([...first.root]).toEqual(["sample-未同期の版 1-200"]);
    expect([...second.root]).toEqual(["sample-未同期の版 201-201"]);
    expect(first.rows.at(-1)![0]).toBe("200");
    expect(second.rows.map((row) => row[0])).toEqual(["201"]);
    expect(second.files.get(`${second.rows[0]![3]}/sketch.js`)?.text).toBe(
      "// 201\n"
    );
    for (const part of ["0", "3", "01", "x", ""]) {
      expect((await request(`?part=${part}`)).status).toBe(404);
    }
  });

  it("届いていない版が無ければ 404", async () => {
    expect((await request()).status).toBe(404);
    expect(pendingParts(0)).toEqual([]);
  });

  it("ログインしていなければ 401、作者以外と別の環境のホストには無いと答える", async () => {
    await saveMany(1);
    viewer.id = null;
    expect((await request()).status).toBe(401);
    viewer.id = ALICE + 1;
    expect((await request()).status).toBe(404);
    viewer.id = ALICE;
    expect((await request("", { id: "sk-none" })).status).toBe(404);
    expect(
      (await request("", { origin: "https://other.example" })).status
    ).toBe(404);
    expect((await request()).status).toBe(200);
  });

  it("止まった同期でも取り出せ、取り出しても何も変わらない", async () => {
    await saveMany(2);
    await stopSync(bench.db, GIST, "missing_copy", null, Date.now());
    const before = bench.snapshot();
    const objects = new Map(bench.objects);
    expect((await unzip(await request())).rows).toHaveLength(2);
    expect(bench.snapshot()).toEqual(before);
    expect(bench.objects).toEqual(objects);
  });
});

describe("30 日を過ぎた未同期の版", () => {
  it("30 日ちょうどまでは数えず、1 ミリ秒でも過ぎたら数える", async () => {
    fillOutbox(2, 1000);
    const count = (now: number) =>
      countLongUnsynced(bench.db, now - LONG_UNSYNCED_AGE_MS);
    const none = { revisions: 0, authors: 0, oldest: null };
    expect(LONG_UNSYNCED_AGE_MS).toBe(30 * DAY);
    expect(await count(1000 + 30 * DAY - 1)).toEqual(none);
    expect(await count(1000 + 30 * DAY)).toEqual(none);
    expect(await count(1000 + 30 * DAY + 1)).toEqual({
      revisions: 2,
      authors: 1,
      oldest: 1000,
    });
  });

  it("日次の Cron は、ログアウトしたままでも止まっていても数えてログに残すだけで、何も消さない", async () => {
    const [first] = await saveMany(2);
    await stopSync(bench.db, GIST, "diverged", null, Date.now());
    const before = bench.snapshot();
    const objects = new Map(bench.objects);
    await wakeStalledSyncs(Date.now() + 40 * DAY);
    const line = logs.find((log) => log.startsWith("gist-sync-stalled "))!;
    expect(JSON.parse(line.slice("gist-sync-stalled ".length))).toEqual({
      woken: 0,
      failed: 0,
      limited: false,
      long: { revisions: 2, authors: 1, oldest: first!.at },
    });
    expect(bench.snapshot()).toEqual(before);
    expect(bench.objects).toEqual(objects);
  });

  /** 控えの後ろに、もう届いた扱いの新しい版を N 個積み、控えを最新 N 版の外へ押し出す。 */
  function pushOutOfWindow() {
    const insert = bench.sqlite.prepare(
      "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
    );
    for (let i = 0; i < REVISION_RETENTION; i += 1) {
      insert.run(GIST, `e${String(i).padStart(39, "0")}`, Date.now() + i);
    }
  }

  it.each([
    ["公開中の作品", null],
    ["Gist が消えて凍結した作品", 1],
  ])(
    "40 日後の片付けは、%s の届いていない版のコピーと素材を消さない",
    async (_name, gistDeletedAt) => {
      const saved = await saveMany(3);
      const sha256 = "c".repeat(64);
      await recordBlob(bench.db, ALICE, {
        sha256,
        size: 4,
        mime: "image/png",
        createdAt: 0,
      } as Parameters<typeof recordBlob>[2]);
      await recordRefs(bench.db, GIST, saved[0]!.revision, [sha256], 0);
      // 作者は素材を手放した。守るのは届いていない版の参照だけ。
      bench.sqlite.prepare("DELETE FROM user_blobs").run();
      pushOutOfWindow();
      bench.sqlite
        .prepare("UPDATE sketches SET gist_deleted_at = ?")
        .run(gistDeletedAt);

      const now = Date.now() + 40 * DAY;
      const report = await retainRevisions(bench.db, bench.bucket, now);
      expect(report.removed).toBeGreaterThan(0);
      expect(await markOrphanBlobs(bench.db, now, 100)).toBe(0);
      const { rows } = await unzip(await request());
      expect(rows.map((row) => [row[2], row[4]])).toEqual(
        saved.map(({ revision }) => [revision, "ok"])
      );
    }
  );

  it("40 日たって片付けが走った後でも、作者が戻れば全部の版が保存した順に届く", async () => {
    const saved = await saveMany(3);
    pushOutOfWindow();
    vi.setSystemTime(Date.now() + 40 * DAY);
    await wakeStalledSyncs(Date.now());
    await retainRevisions(bench.db, bench.bucket, Date.now());

    expect(await bench.step()).toMatchObject({ kind: "synced", revisions: 3 });
    bench.expectHistory([
      ...saved.map(({ revision }) => revision).reverse(),
      bench.base,
    ]);
    expect((await request()).status).toBe(404);
  });
});
