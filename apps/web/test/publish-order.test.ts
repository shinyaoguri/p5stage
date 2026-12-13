/**
 * 配信処理の完了順 (#778)。
 *
 * `publishRevision` は R2 へ書いてから D1 の配信の版 (`current_revision`) を進める。R2 の
 * 書き込みは版ごとに遅れ方が違うので、**古い版の処理が新しい版の処理より後に終わる**ことがある。
 * そのとき配信の版を新→旧へ戻さない。保存同士は Gist で版ができた時刻 (世代) で比べ、
 * 再検証・埋め合わせは読み始めた時点の版を条件に含めて、空振りしたら知らせない。
 *
 * どの組み合わせも完了順を両方向に入れ替え、配信の版・作品の顔 (公開版)・知らせが
 * 一致することを確かめる。D1 は Node 同梱の SQLite に実際のマイグレーションを当てたもの、
 * R2 は版ごとに書き込みを止められる偽物。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

const env: { DB?: D1Database; CONTENT?: R2Bucket } = {};
vi.mock("cloudflare:workers", () => ({ env }));

const notified: { revision: string; sealed: boolean }[] = [];
vi.mock("../src/lib/live/notify", () => ({
  notifyRevision: (_sketchId: string, revision: string, sealed: boolean) => {
    notified.push({ revision, sealed });
  },
}));

const { publishRevision } = await import("../src/lib/sketches/publish");
const { createSketchFromGist } = await import("../src/lib/sketches/store");

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const OWNER = 7;
const ID = "AAAAAAAAAAAAAAAA";
const GIST = "gist-a";

let sqlite: DatabaseSync;

/** 版ごとに止めておける R2 の書き込み。止めていない版はすぐ書ける。 */
const held = new Map<string, { promise: Promise<void>; release: () => void }>();

function hold(revision: string): () => void {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  held.set(revision, { promise, release });
  return release;
}

/** D1 の文を走らせる直前に挟む待ち。`clearDeliveryBlock` の直前で止めるのに使う。 */
let beforeRun: (sql: string) => Promise<void> = () => Promise.resolve();

function asD1(): D1Database {
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: async () => {
      await beforeRun(sql);
      return { results: sqlite.prepare(sql).all(...args) };
    },
    first: async () => {
      await beforeRun(sql);
      return sqlite.prepare(sql).get(...args) ?? null;
    },
    run: async () => {
      await beforeRun(sql);
      const info = sqlite.prepare(sql).run(...args);
      return {
        results: [],
        success: true,
        meta: { changes: Number(info.changes) },
      };
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: readonly { run: () => Promise<unknown> }[]) => {
      const results: unknown[] = [];
      for (const each of statements) results.push(await each.run());
      return results;
    },
  } as unknown as D1Database;
}

function asR2(): R2Bucket {
  return {
    put: async (key: string) => {
      const revision =
        key
          .split("/")
          .pop()
          ?.replace(/\.json$/, "") ?? "";
      await held.get(revision)?.promise;
      return null;
    },
  } as unknown as R2Bucket;
}

function row(): { current: unknown; published: unknown } {
  const found = sqlite
    .prepare(
      `SELECT current_revision AS current, published_revision AS published
         FROM sketches WHERE id = ?`
    )
    .get(ID) as { current: unknown; published: unknown };
  return { current: found.current, published: found.published };
}

function files(label: string) {
  return { "sketch.js": `// ${label}` };
}

/** エディタの保存 (区切らない)。世代は Gist でその版ができた時刻。 */
function save(revision: string, committedAt: number) {
  return publishRevision(ID, GIST, revision, files(revision), null, false, {
    committedAt,
  });
}

/** 再検証・閲覧時の埋め合わせ (区切る)。読み始めた時点の配信の版を添える。 */
function revalidate(revision: string, committedAt: number, expected: unknown) {
  return publishRevision(ID, GIST, revision, files(revision), "etag", true, {
    committedAt,
    expected: expected as string | null,
  });
}

/** 走らせた処理が R2 の手前で止まるまで回す。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${String(OWNER)}, 'owner', NULL, 0, 0)`
  );
  env.DB = asD1();
  env.CONTENT = asR2();
  held.clear();
  notified.length = 0;
  beforeRun = () => Promise.resolve();
  await createSketchFromGist(
    env.DB,
    OWNER,
    { title: "t", description: "", visibility: "public" },
    GIST,
    true,
    0,
    null,
    ID
  );
});

describe("保存同士 (世代で比べる)", () => {
  it("古い版の書き込みが後から終わっても、配信の版を戻さず知らせもしない", async () => {
    const release = hold("old");
    const older = save("old", 1_000);
    await settle();
    expect(await save("new", 2_000)).toBe(true);
    release();
    await older;

    expect(row()).toEqual({ current: "new", published: null });
    expect(notified).toEqual([{ revision: "new", sealed: false }]);
  });

  it("順に終われば新しい版まで進み、どちらも知らせる", async () => {
    await save("old", 1_000);
    await save("new", 2_000);

    expect(row()).toEqual({ current: "new", published: null });
    expect(notified.map((each) => each.revision)).toEqual(["old", "new"]);
  });

  it("世代の分からない (列ができる前の) 作品でも、次の保存は進む", async () => {
    sqlite.exec(
      `UPDATE sketches SET current_revision = 'legacy' WHERE id = '${ID}'`
    );
    await save("new", 2_000);
    expect(row().current).toBe("new");
  });
});

describe("再検証と保存 (読み始めた時点の版を条件にする)", () => {
  beforeEach(() => {
    sqlite.exec(
      `UPDATE sketches SET current_revision = 'base', published_revision = 'base'
        WHERE id = '${ID}'`
    );
  });

  it("再検証が保存より後に終われば空振りし、知らせない", async () => {
    const release = hold("github");
    const checking = revalidate("github", 1_000, "base");
    await settle();
    await save("saved", 2_000);
    release();
    await checking;

    expect(row()).toEqual({ current: "saved", published: "base" });
    expect(notified).toEqual([{ revision: "saved", sealed: false }]);
  });

  it("再検証が先に終われば、その版を顔にしてから保存が進む", async () => {
    const release = hold("saved");
    const saving = save("saved", 2_000);
    await settle();
    await revalidate("github", 1_000, "base");
    release();
    await saving;

    expect(row()).toEqual({ current: "saved", published: "github" });
    expect(notified).toEqual([
      { revision: "github", sealed: true },
      { revision: "saved", sealed: false },
    ]);
  });

  it("配信の版を進めてから顔を書くまでの間に保存が割り込んでも、保存の版を顔にしない", async () => {
    // 以前は配信の版を進める文と区切り (`sealEdit`) が別の文で、間に入った保存の版
    // (編集の回の途中で、作者以外にはまだ見せない版) が顔になりえた。
    let releaseGap = () => {};
    const gap = new Promise<void>((resolve) => {
      releaseGap = resolve;
    });
    let paused = false;
    beforeRun = async (sql) => {
      if (!paused && sql.includes("delivery_blocked_at = NULL")) {
        paused = true;
        await gap;
      }
    };
    const checking = revalidate("github", 1_000, "base");
    await vi.waitFor(() => {
      expect(paused).toBe(true);
    });
    await save("saved", 2_000);
    releaseGap();
    await checking;

    expect(row()).toEqual({ current: "saved", published: "github" });
  });
});

describe("閲覧時の埋め合わせと保存", () => {
  it("埋め合わせが保存より後に終われば空振りする", async () => {
    const release = hold("github");
    const filling = revalidate("github", 1_000, null);
    await settle();
    await save("saved", 2_000);
    release();
    await filling;

    expect(row()).toEqual({ current: "saved", published: null });
    expect(notified).toEqual([{ revision: "saved", sealed: false }]);
  });

  it("埋め合わせが先に終われば、その版を顔にしてから保存が進む", async () => {
    const release = hold("saved");
    const saving = save("saved", 2_000);
    await settle();
    await revalidate("github", 1_000, null);
    release();
    await saving;

    expect(row()).toEqual({ current: "saved", published: "github" });
    expect(notified.map((each) => each.revision)).toEqual(["github", "saved"]);
  });
});
