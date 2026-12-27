/**
 * 研究用の記録の API (#1341 / ADR 0815 決定 1・3〜5)。
 *
 * ログインの確認だけを差し替え、API から研究用の D1 の文までを本物で通す
 * (service binding の先は `apps/stats` の処理そのもの)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  environmentOrigins,
  newResearchLogId,
  type ResearchLogService,
} from "@p5stage/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as store from "../../stats/src/log-store";
import { asD1 } from "../../stats/test/helpers/sqlite-d1";

const env: Record<string, unknown> = {};
vi.mock("cloudflare:workers", () => ({ env }));

let viewer: number | null = null;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: () =>
    Promise.resolve(viewer === null ? null : { user: { id: viewer } }),
}));

const mode = await import("../src/pages/api/research/mode");
const recording = await import("../src/pages/api/research/recording");
const log = await import("../src/pages/api/research/log");
const visits = await import("../src/pages/api/research/visits");
const events = await import("../src/pages/api/research/visits/[id]/events");

const WEB = environmentOrigins("production").PUBLIC_WEB_ORIGIN;
const MIGRATIONS = new URL("../../stats/migrations/", import.meta.url);
const ALICE = 101;
const BOB = 202;

type Handler = (context: never) => Response | Promise<Response>;

interface Init {
  readonly body?: unknown;
  readonly country?: string;
  readonly origin?: string;
  readonly id?: string;
}

async function call(handler: unknown, method: string, init: Init = {}) {
  const url = new URL("/api/research/x", WEB);
  const request = new Request(url, {
    method,
    headers: { Origin: init.origin ?? WEB },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  Object.assign(request, { cf: { country: init.country ?? "JP" } });
  return await (handler as Handler)({
    request,
    url,
    params: { id: init.id },
  } as never);
}

const modeOf = async (init?: Init) =>
  ((await (await call(mode.GET, "GET", init)).json()) as { mode: string }).mode;

const start = async (init?: Init) =>
  (
    (await (await call(visits.POST, "POST", init)).json()) as {
      visit: string | null;
    }
  ).visit;

const code = (seq: number) => ({
  tab: "00000000000000aa",
  page: "00000000000000bb",
  seq,
  at: 100,
  kind: "code",
  values: { to: "open" },
});

const send = async (id: string, body: unknown = [code(0)], init: Init = {}) =>
  call(events.POST, "POST", { ...init, id, body });

const own = async () => (await call(log.GET, "GET")).json();

/** 訪問を始めて 1 件残す。 */
async function record(): Promise<string> {
  const visit = await start();
  expect(visit).not.toBeNull();
  expect(await (await send(visit!)).json()).toEqual({ open: true });
  return visit!;
}

let sqlite: DatabaseSync;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  const db = asD1(sqlite);
  const service: ResearchLogService = {
    isRecording: (id) => store.isRecording(db, id),
    setRecording: (id, on) => store.setRecording(db, id, on),
    startVisit: (id) => store.startVisit(db, id, new Date()),
    append: async (id, visit, list) =>
      (await store.appendEvents(db, id, visit, list, new Date()))
        ? "open"
        : "closed",
    read: (id, cursor) => store.readOwnLog(db, id, cursor, 2),
    erase: (id) => store.eraseOwnLog(db, id),
  };
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, {
    ...environmentOrigins("production"),
    PUBLIC_STATS_ORIGIN: "https://stats.p5stage.org",
    PRIVACY_VERSION: "2027-01-29",
    RESEARCH_LOG: service,
  });
  viewer = ALICE;
});

describe("送り方", () => {
  it("ログイン中は log、未ログインは counts", async () => {
    expect(await modeOf()).toBe("log");
    viewer = null;
    expect(await modeOf()).toBe("counts");
  });

  it("本人が止めたら off。再開すれば戻る", async () => {
    const set = (on: boolean) =>
      call(recording.PUT, "PUT", { body: { recording: on } });
    expect((await set(false)).status).toBe(200);
    expect(await modeOf()).toBe("off");
    await set(true);
    expect(await modeOf()).toBe("log");
  });

  it.each(["DE", "NO", "XX", "T1"])("接続元が %s なら off", async (country) => {
    expect(await modeOf({ country })).toBe("off");
    viewer = null;
    expect(await modeOf({ country })).toBe("off");
  });

  it.each([{ PUBLIC_STATS_ORIGIN: "" }, { PRIVACY_VERSION: undefined }])(
    "送り始めていなければ off (%j)",
    async (vars) => {
      Object.assign(env, vars);
      expect(await modeOf()).toBe("off");
      viewer = null;
      expect(await modeOf()).toBe("off");
    }
  );

  it("研究用の Worker が無い・答えないときも off", async () => {
    env.RESEARCH_LOG = {
      isRecording: () => Promise.reject(new Error("down")),
    };
    expect(await modeOf()).toBe("off");
    delete env.RESEARCH_LOG;
    expect(await modeOf()).toBe("off");
  });

  it("共有キャッシュに載せない", async () => {
    const response = await call(mode.GET, "GET");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("記録を受ける", () => {
  it("画面が送ってきても、集めない接続元からは始めず、足さない", async () => {
    expect(await start({ country: "FR" })).toBeNull();
    const visit = await record();
    const refused = await send(visit, [code(1)], { country: "FR" });
    expect(await refused.json()).toEqual({ open: false });
    expect(await own()).toHaveLength(1);
  });

  it("止めた後は、続いていた訪問にも入らない", async () => {
    const visit = await record();
    await call(recording.PUT, "PUT", { body: { recording: false } });
    expect(await (await send(visit, [code(1)])).json()).toEqual({
      open: false,
    });
    expect(await start()).toBeNull();
    expect(await own()).toHaveLength(1);
  });

  it("ほかの人の訪問には入らない", async () => {
    const visit = await record();
    viewer = BOB;
    expect(await (await send(visit, [code(1)])).json()).toEqual({
      open: false,
    });
  });

  it("決めた形でない記録は 400", async () => {
    const body = [{ ...code(0), values: { to: "https://example.com" } }];
    expect((await send(newResearchLogId(), body)).status).toBe(400);
  });

  it("頻度の上限に当たったら 429 (訪問は捨てさせない)", async () => {
    env.RESEARCH_LOG = { append: () => Promise.resolve("limited") };
    expect((await send(newResearchLogId())).status).toBe(429);
  });
});

describe("本人の取り出しと消去", () => {
  it("頁をまたいで全件を 1 つの JSON で返す。本人の分だけ", async () => {
    const visit = await start();
    await send(visit!, [0, 1, 2, 3, 4].map(code));
    const response = await call(log.GET, "GET");
    expect(response.headers.get("Content-Disposition")).toContain("attachment");
    const rows = (await response.json()) as { seq: number; detail: unknown }[];
    expect(rows.map((row) => row.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(rows[0]).toMatchObject({ kind: "code", detail: { to: "open" } });

    viewer = BOB;
    expect(await own()).toEqual([]);
  });

  it("途中で読めなくなったら、欠けたまま終わらせない", async () => {
    let page = 0;
    env.RESEARCH_LOG = {
      read: () =>
        page++ === 0
          ? Promise.resolve({
              rows: [],
              next: { visit: "a", page: "b", seq: 0 },
            })
          : Promise.reject(new Error("down")),
    };
    await expect((await call(log.GET, "GET")).text()).rejects.toThrow();
  });

  it("全部消すと本人の分だけ消え、古い訪問には入らない", async () => {
    const visit = await record();
    viewer = BOB;
    await record();
    viewer = ALICE;
    expect((await call(log.DELETE, "DELETE")).status).toBe(204);
    expect(await own()).toEqual([]);
    expect(await (await send(visit, [code(1)])).json()).toEqual({
      open: false,
    });
    viewer = BOB;
    expect(await own()).toHaveLength(1);
  });

  it("送り始めていなくても、どの国からでも使える", async () => {
    await record();
    env.PUBLIC_STATS_ORIGIN = "";
    const country = "DE";
    expect((await call(recording.GET, "GET", { country })).status).toBe(200);
    expect((await call(log.GET, "GET", { country })).status).toBe(200);
    expect((await call(log.DELETE, "DELETE", { country })).status).toBe(204);
  });
});

describe("断るもの", () => {
  const all = [
    ["GET", recording.GET],
    ["PUT", recording.PUT],
    ["GET", log.GET],
    ["DELETE", log.DELETE],
    ["POST", visits.POST],
    ["POST", events.POST],
  ] as const;

  it.each(all)("未ログインの %s は 401", async (method, handler) => {
    viewer = null;
    expect((await call(handler, method)).status).toBe(401);
  });

  it.each(all)(
    "研究用の Worker が無い環境の %s は 503",
    async (method, handler) => {
      delete env.RESEARCH_LOG;
      expect((await call(handler, method)).status).toBe(503);
    }
  );

  it.each(all.filter(([method]) => method !== "GET"))(
    "別のオリジンからの %s は 403",
    async (method, handler) => {
      const origin = "https://preview.p5stage.org";
      expect((await call(handler, method, { origin })).status).toBe(403);
    }
  );
});
