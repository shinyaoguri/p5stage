/** 「いま上演中」の知らせ (#1508 / ADR 1508)。Cast の側の送る順と、サーバの側の見える範囲。 */

import { environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import { NOTICE_LEASE_MS } from "../src/lib/stages/performance-notice";
import { listPerformances } from "../src/lib/stages/performances";
import { DELETE, PUT } from "../src/pages/api/cast/performances";
import type { Answer } from "../src/scripts/cast/cast-api";
import { StageNotice, type Notice } from "../src/scripts/cast/stage-notice";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env, waitUntil: () => undefined }));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () => (viewer ? { user: { id: viewer } } : null),
}));

const OK: Answer<unknown> = { ok: true, value: null };
const refused = (kind: "offline" | "login"): Answer<unknown> => ({
  ok: false,
  refusal: { kind, message: kind },
});
const settle = () => new Promise((done) => setTimeout(done));

describe("知らせる側", () => {
  const work = (id: string): Notice => ({
    stage: "S",
    work: id,
    mapping: null,
  });
  let answers: Answer<unknown>[];
  let sent: (string | null)[];
  let refusals: string[];
  let notice: StageNotice;
  beforeEach(() => {
    answers = [];
    sent = [];
    refusals = [];
    notice = new StageNotice(
      async (_, next) => {
        sent.push(next?.work ?? null);
        await settle();
        return answers.shift() ?? OK;
      },
      (message) => refusals.push(message)
    );
  });

  it("出すと選ぶまで送らず、映すものが替わったときと間隔ごとに送る", async () => {
    notice.set(work("a"));
    notice.beat();
    await settle();
    expect(sent).toEqual([]);
    notice.turn(true);
    await vi.waitFor(() => expect(sent).toEqual(["a"]));
    await settle();
    notice.set(work("a"));
    expect(sent).toEqual(["a"]);
    notice.beat();
    await settle();
    await settle();
    notice.set(work("b"));
    await vi.waitFor(() => expect(sent).toEqual(["a", "a", "b"]));
  });

  it("送っている間に替わったら、最後のものだけを後から送る", async () => {
    notice.turn(true);
    notice.set(work("a"));
    notice.set(work("b"));
    notice.set(work("c"));
    notice.set(null);
    await vi.waitFor(() => expect(sent).toEqual(["a", null]));
    await vi.waitFor(() => expect(notice.shownOn).toBeNull());
  });

  it("通信できなければ次の間隔まで待ち、断られたらやめる", async () => {
    answers = [refused("offline"), OK, refused("login")];
    notice.turn(true);
    notice.set(work("a"));
    await settle();
    await settle();
    notice.set(work("b"));
    expect(sent).toEqual(["a"]);
    notice.beat();
    await vi.waitFor(() => expect(sent).toEqual(["a", "b"]));
    await settle();
    expect(notice.on).toBe(true);
    notice.beat();
    await vi.waitFor(() => expect(notice.on).toBe(false));
    expect(refusals).toEqual(["login"]);
    expect(notice.shownOn).toBeNull();
  });
});

describe("ステージのページに出る範囲", () => {
  const [OWNER, GUEST, OTHER] = [1, 2, 3];
  const STAGE = "11111111-1111-4111-8111-111111111111";
  const MAPPING = "22222222-2222-4222-8222-222222222222";
  const NOW = 1_700_000_000_000;
  let sql: ReturnType<typeof migratedSqlite>;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    sql = migratedSqlite();
    sql.exec(
      `INSERT INTO users (id,login,created_at,updated_at) VALUES
         (${OWNER},'castle',1,1),(${GUEST},'guest',1,1),(${OTHER},'other',1,1);
       INSERT INTO stages (id,owner_id,name,visibility,scene,created_at,updated_at)
         VALUES ('${STAGE}',${OWNER},'城','public',
                 '{"solids":[],"projectors":[],"seat":[0,0,0]}',0,0);
       INSERT INTO sketches (id,owner_id,title,visibility,current_revision,
                             published_revision,created_at,updated_at) VALUES
         ('PublicSketch0001',${OTHER},'波','public','r','r',1,1),
         ('PublicSketch0002',${OTHER},'雪','public','r','r',1,1),
         ('HiddenSketch0001',${GUEST},'下見','unlisted','r','r',1,1);`
    );
    Object.assign(env, environmentOrigins("production"), { DB: asD1(sql) });
    // Cast を提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する。
    vi.spyOn(phases, "phaseOf").mockReturnValue("production");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    sql.close();
    for (const key of Object.keys(env)) delete env[key];
  });

  async function call(
    who: number,
    handler: typeof PUT,
    { work = "PublicSketch0001", performer = "", origin = "" } = {}
  ): Promise<number> {
    viewer = who;
    const url = new URL(
      `/api/cast/performances?stage=${STAGE}${performer && `&performer=${performer}`}`,
      String(env.PUBLIC_WEB_ORIGIN)
    );
    const request = new Request(url, {
      method: handler === PUT ? "PUT" : "DELETE",
      headers: {
        Origin: origin || String(env.PUBLIC_CAST_ORIGIN),
        "Sec-Fetch-Site": origin ? "cross-site" : "same-site",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ work, mapping: MAPPING }),
    });
    const response = await handler({
      request,
      url,
      params: {},
    } as unknown as Parameters<typeof PUT>[0]);
    return response.status;
  }
  const listed = async () =>
    (await listPerformances(asD1(sql), STAGE, Date.now())).map(
      ({ performer, work }) => `${performer}: ${work?.title ?? "-"}`
    );

  it("映しているものを出し、替え、下げる。持ち主が先頭に並ぶ", async () => {
    expect(await call(GUEST, PUT)).toBe(204);
    vi.advanceTimersByTime(1000);
    expect(await call(OWNER, PUT)).toBe(204);
    expect(await listed()).toEqual(["castle: 波", "guest: 波"]);
    await call(GUEST, PUT, { work: "PublicSketch0002" });
    expect(await listed()).toEqual(["castle: 波", "guest: 雪"]);
    expect(await call(OWNER, DELETE)).toBe(204);
    expect(await listed()).toEqual(["guest: 雪"]);
  });

  it("知らせが途切れたら出さない", async () => {
    await call(GUEST, PUT);
    vi.advanceTimersByTime(NOTICE_LEASE_MS);
    expect(await listed()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(await listed()).toEqual([]);
  });

  it("限定公開の作品は、上演中とだけ出す。途中で限定公開にしても同じ", async () => {
    expect(await call(GUEST, PUT, { work: "HiddenSketch0001" })).toBe(204);
    expect(await call(OWNER, PUT)).toBe(204);
    sql.exec(`UPDATE sketches SET visibility='unlisted'`);
    const rows = await listPerformances(asD1(sql), STAGE, Date.now());
    expect(rows.map(({ work }) => work)).toEqual([null, null]);
    expect(JSON.stringify(rows)).not.toContain("HiddenSketch0001");
  });

  it("持ち主だけが、ほかの人の上演を外せる。続けて知らせても戻らず、次の上演では出る", async () => {
    await call(GUEST, PUT);
    expect(await call(OTHER, DELETE, { performer: "guest" })).toBe(403);
    expect(await listed()).toHaveLength(1);
    expect(await call(OWNER, DELETE, { performer: "guest" })).toBe(204);
    await call(GUEST, PUT);
    expect(await listed()).toEqual([]);
    vi.advanceTimersByTime(NOTICE_LEASE_MS + 1);
    await call(GUEST, PUT);
    expect(await listed()).toHaveLength(1);
  });

  it("未ログイン・別のサイト・映せない作品・限定公開のステージでは出せない", async () => {
    expect(await call(0, PUT)).toBe(401);
    expect(await call(GUEST, PUT, { origin: "https://evil.example" })).toBe(
      403
    );
    expect(await call(OTHER, PUT, { work: "HiddenSketch0001" })).toBe(404);
    sql.exec(`UPDATE stages SET visibility='unlisted'`);
    expect(await call(GUEST, PUT)).toBe(404);
    expect(await listed()).toEqual([]);
  });
});
