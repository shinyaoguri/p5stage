/**
 * 利用者ごとの Gist への保存の上限 (#960 / ADR 0148)。
 *
 * - サーバー (`reserveGistSave`) は、直近 1 時間の保存が上限に達した利用者を断り、次の枠が
 *   空くまでの秒数を返す。利用者ごとに数え、窓を出た行は消す
 * - 通しで: 偽の時計の下で、同じ利用者の 2 つの作品 (2 つのタブ) が 5 秒おきに実行し、
 *   手動保存も混ぜる。サーバーの代わりに本物の `reserveGistSave` を当てた偽の保存先を置き、
 *   どの 1 時間をとっても上限を超えて通らないこと、上限の後も再開して最後の実行が保存されることを
 *   確かめる
 *
 * D1 は Node 同梱の SQLite に実際のマイグレーションをすべて当てたもの。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GIST_SAVE_LIMIT,
  PUSH_SAVE_LIMIT,
  GIST_SAVE_WINDOW_MS,
  gistSaveLimitedResponse,
  reserveGistSave,
} from "../src/lib/sketches/save-quota";
import { SketchSaver } from "../src/scripts/sketch/sketch-saver";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const USER = 7;
const OTHER = 8;
const HOUR = GIST_SAVE_WINDOW_MS;

let sqlite: DatabaseSync;

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(db: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    first: () => Promise.resolve(db.prepare(sql).get(...args) ?? null),
    run: () => {
      const info = db.prepare(sql).run(...args);
      return Promise.resolve({
        success: true,
        meta: { changes: Number(info.changes) },
      });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

function rows(userId: number): number {
  const row = sqlite
    .prepare("SELECT COUNT(*) AS n FROM gist_save_slots WHERE user_id = ?")
    .get(userId) as { n: number };
  return Number(row.n);
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS).sort()) {
    if (!name.endsWith(".sql")) continue;
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  const insertUser = sqlite.prepare(
    "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, ?, NULL, 0, 0)"
  );
  insertUser.run(USER, "author");
  insertUser.run(OTHER, "other");
});

describe("reserveGistSave", () => {
  it("1 時間に上限の回数までは通し、次を断って次の枠が空くまでの秒数を返す", async () => {
    const db = asD1(sqlite);
    const start = 1_000_000_000_000;
    for (let i = 0; i < GIST_SAVE_LIMIT; i += 1) {
      expect(await reserveGistSave(db, USER, start + i * 1000)).toEqual({
        ok: true,
      });
    }
    const now = start + GIST_SAVE_LIMIT * 1000;
    // 最初の 1 回 (start) が窓を出るまで。
    expect(await reserveGistSave(db, USER, now)).toEqual({
      ok: false,
      retryAfterSeconds: Math.ceil((start + HOUR - now) / 1000),
    });
    // 断った分は数えない。
    expect(rows(USER)).toBe(GIST_SAVE_LIMIT);

    // 最初の 1 回が窓を出たら 1 回だけ通る。
    expect(await reserveGistSave(db, USER, start + HOUR)).toEqual({
      ok: true,
    });
    expect((await reserveGistSave(db, USER, start + HOUR)).ok).toBe(false);
  });

  it("秒の端数は切り上げ、少なくとも 1 秒待たせる", async () => {
    const db = asD1(sqlite);
    for (let i = 0; i < 3; i += 1)
      await reserveGistSave(db, USER, i, "patch", 3);
    expect(await reserveGistSave(db, USER, HOUR - 1, "patch", 3)).toEqual({
      ok: false,
      retryAfterSeconds: 1,
    });
    expect(await reserveGistSave(db, USER, 1500, "patch", 3)).toEqual({
      ok: false,
      retryAfterSeconds: Math.ceil((HOUR - 1500) / 1000),
    });
  });

  it("上限を超えて行があっても (上限を下げた直後)、数が上限を下回る時刻を返す", async () => {
    const db = asD1(sqlite);
    for (let i = 0; i < 5; i += 1) await reserveGistSave(db, USER, i * 1000);
    // 上限 3 なら、古い方から 3 つ (0・1・2 秒) が出て 2 つになるとき。
    expect(await reserveGistSave(db, USER, 10_000, "patch", 3)).toEqual({
      ok: false,
      retryAfterSeconds: Math.ceil((2000 + HOUR - 10_000) / 1000),
    });
  });

  it("まとめて受け取った保存は、版の数だけ数える。入りきらなければ 1 版も数えない (#913)", async () => {
    const db = asD1(sqlite);
    const reserve = (at: number, versions: number) =>
      reserveGistSave(db, USER, at, "push", 10, versions);
    expect(await reserve(0, 4)).toEqual({ ok: true });
    expect(await reserve(1000, 4)).toEqual({ ok: true });
    // あと 2 版。3 版は、最初の 4 版が窓を出れば入る。
    const wait = (from: number, at: number) => ({
      ok: false,
      retryAfterSeconds: (from + HOUR - at) / 1000,
    });
    expect(await reserve(2000, 3)).toEqual(wait(0, 2000));
    // 7 版は、次の 4 版も出るまで入らない。
    expect(await reserve(2000, 7)).toEqual(wait(1000, 2000));
    expect(rows(USER)).toBe(2);
    expect(await reserve(2000, 2)).toEqual({ ok: true });
    expect(await reserve(HOUR, 4)).toEqual({ ok: true });
  });

  it("利用者ごとに数える", async () => {
    const db = asD1(sqlite);
    for (let i = 0; i < 3; i += 1)
      await reserveGistSave(db, USER, i, "patch", 3);
    expect((await reserveGistSave(db, USER, 10, "patch", 3)).ok).toBe(false);
    expect(await reserveGistSave(db, OTHER, 10, "patch", 3)).toEqual({
      ok: true,
    });
  });

  it("Gist へ後から送る経路は別に数え、上限も広い (#1228)", async () => {
    const db = asD1(sqlite);
    for (let i = 0; i < GIST_SAVE_LIMIT; i += 1) {
      await reserveGistSave(db, USER, i);
    }
    expect((await reserveGistSave(db, USER, 1000)).ok).toBe(false);

    for (let i = 0; i < PUSH_SAVE_LIMIT; i += 1) {
      const reserved = await reserveGistSave(db, USER, 2000 + i, "push");
      expect(reserved.ok).toBe(true);
    }
    // 待ち時間も、その経路の古い 1 回が窓を出るまで。
    expect(await reserveGistSave(db, USER, 5000, "push")).toEqual({
      ok: false,
      retryAfterSeconds: (2000 + HOUR - 5000) / 1000,
    });
    // 直接書く経路は、自分の分が窓を出れば通る。
    expect(await reserveGistSave(db, USER, HOUR)).toEqual({ ok: true });
  });

  it("窓を出た行は、同じ利用者の次の保存が消す", async () => {
    const db = asD1(sqlite);
    for (let i = 0; i < 10; i += 1) await reserveGistSave(db, USER, i * 1000);
    await reserveGistSave(db, OTHER, 0);
    expect(rows(USER)).toBe(10);

    await reserveGistSave(db, USER, 5000 + HOUR);
    // 0〜5 秒の 6 行が窓を出た。他の利用者の行には触らない。
    expect(rows(USER)).toBe(5);
    expect(rows(OTHER)).toBe(1);
  });

  it("D1 が失敗したら通す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      prepare: () => {
        throw new Error("D1 down");
      },
    } as unknown as D1Database;
    expect(await reserveGistSave(broken, USER, 0)).toEqual({ ok: true });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("断る応答は 429 save_rate_limit で、Retry-After に秒数を載せ、共有キャッシュに載せない", async () => {
    const response = gistSaveLimitedResponse(42);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: "save_rate_limit" });
  });
});

describe("5 秒おきに実行し続ける作者 (偽の時計の通し)", () => {
  const START = Date.UTC(2026, 11, 16, 1, 0, 0);

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * 保存の API の代わり。`files.ts` の PUT と同じく、Gist が紐付いた作品の保存を本物の
   * `reserveGistSave` で数え、断ったら 429 を返す。通った保存の時刻を作品ごとに残す。
   */
  function fakeServer() {
    const db = asD1(sqlite);
    const accepted: { sketch: string; at: number; code: string }[] = [];
    let refused = 0;
    let revision = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const sketch = /\/api\/sketches\/([^/]+)\/files/.exec(url)?.[1] ?? "";
        const body = JSON.parse(String(init.body)) as {
          files: Record<string, string>;
        };
        const now = Date.now();
        const quota = await reserveGistSave(db, USER, now);
        if (!quota.ok) {
          refused += 1;
          return gistSaveLimitedResponse(quota.retryAfterSeconds);
        }
        revision += 1;
        accepted.push({
          sketch,
          at: now,
          code: body.files["sketch.js"] ?? "",
        });
        return Response.json({
          gist: {
            id: `gist-${sketch}`,
            url: `https://gist.github.com/u/gist-${sketch}`,
            revision: `rev${revision}`,
            committedAt: now,
          },
        });
      })
    );
    return {
      accepted,
      get refused() {
        return refused;
      },
    };
  }

  /** 1 つのタブ。実行は `run`、保存ボタンは `saveNow`。 */
  function tab(sketch: string) {
    let current: Record<string, string> = {
      "index.html": "<!doctype html>",
      "sketch.js": `// ${sketch} 0`,
    };
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: sketch,
    });
    saver.adopt(
      sketch,
      {
        id: `gist-${sketch}`,
        url: `https://gist.github.com/u/gist-${sketch}`,
        revision: "rev0",
      },
      current
    );
    return {
      saver,
      code: () => current["sketch.js"],
      run(step: number) {
        current = { ...current, "sketch.js": `// ${sketch} ${step}` };
        saver.markDirty();
        saver.scheduleSave(current);
      },
      edit(step: number) {
        current = { ...current, "sketch.js": `// ${sketch} typed ${step}` };
        saver.markDirty();
      },
    };
  }

  /** どの 1 時間 (半開区間) をとっても通った数が上限以下か。 */
  function maxInAnyHour(times: number[]): number {
    const sorted = [...times].sort((a, b) => a - b);
    let max = 0;
    let first = 0;
    for (let last = 0; last < sorted.length; last += 1) {
      while ((sorted[last] ?? 0) - (sorted[first] ?? 0) >= HOUR) first += 1;
      max = Math.max(max, last - first + 1);
    }
    return max;
  }

  it("2 つの作品と手動保存を合算して 1 時間に上限までに抑え、上限の後も再開して最後の実行を残す", async () => {
    vi.useFakeTimers({ now: START });
    const server = fakeServer();
    const a = tab("SKETCHA000000000");
    const b = tab("SKETCHB000000000");

    // 2 時間、5 秒おきに両方の作品で実行する (合わせて 1 時間に 1,440 回)。
    // 作品 A は 1 分ごとに打ってから保存ボタンも押す。
    const steps = (2 * HOUR) / 5000;
    for (let step = 1; step <= steps; step += 1) {
      a.run(step);
      b.run(step);
      if (step % 12 === 0) {
        a.edit(step);
        void a.saver.saveNow();
      }
      await vi.advanceTimersByTimeAsync(5000);
    }
    // 実行を止めて、待ちが明けるまで待つ。
    await vi.advanceTimersByTimeAsync(HOUR);

    const times = server.accepted.map((save) => save.at);
    expect(maxInAnyHour(times)).toBe(GIST_SAVE_LIMIT);
    expect(server.refused).toBeGreaterThan(0);
    // 上限に当たった後の 2 時間目にも保存が通っている (止まりきらない)。
    expect(times.some((at) => at >= START + HOUR + 60_000)).toBe(true);
    // 両方の作品の保存が通っている。
    for (const sketch of ["SKETCHA000000000", "SKETCHB000000000"]) {
      expect(server.accepted.some((save) => save.sketch === sketch)).toBe(true);
    }
    // 最後に送った中身は、どちらの作品でも手元の最後の中身。
    const last = (sketch: string) =>
      server.accepted.filter((save) => save.sketch === sketch).at(-1)?.code;
    expect(last("SKETCHA000000000")).toBe(a.code());
    expect(last("SKETCHB000000000")).toBe(b.code());
    expect(a.saver.state.status).toBe("saved");
    expect(b.saver.state.status).toBe("saved");
  });

  it("上限に届かない頻度 (1 時間に 360 回未満) なら、1 度も断らない", async () => {
    vi.useFakeTimers({ now: START });
    const server = fakeServer();
    const a = tab("SKETCHA000000000");

    // 11 秒おきに 1 時間 (327 回)。
    for (let step = 1; step * 11_000 <= HOUR; step += 1) {
      a.run(step);
      await vi.advanceTimersByTimeAsync(11_000);
    }
    expect(server.refused).toBe(0);
    expect(server.accepted).toHaveLength(Math.floor(HOUR / 11_000));
  });
});
