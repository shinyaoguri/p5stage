/**
 * スタジオの API の公開判定 (#1172)。
 *
 * 段階を戻したときに、参加側と主催側を分けて止められること、判定が所属・主催の権限に
 * 置き換わらない (追加の条件である) ことを、実際のハンドラと D1 の文で確かめる。
 */

import { readdirSync } from "node:fs";

import { environmentOrigins, type Environment } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import { studioAccess } from "../src/lib/studios/release";
import { createCollection, createStudio } from "../src/lib/studios/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
vi.mock("../src/lib/sketches/push-save-flow", () => ({
  hurryRevision: async () => undefined,
}));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () =>
    viewer ? { user: { id: viewer, login: "u", avatarUrl: null } } : null,
}));

const HOST = 1;
const MEMBER = 2;
const OUTSIDER = 3;
const OWN_SKETCH = "memberSketch0001";
const HOST_SKETCH = "hostSketch000001";
const API = new URL("../src/pages/api/studios/", import.meta.url);

type Side = "participation" | "hosting";
interface Case {
  readonly file: string;
  readonly method: string;
  /** どちらの段階で止まるか。 */
  readonly side: Side;
  readonly body?: unknown;
  /** 未ログインの応答。既定は 401。 */
  readonly signedOut?: number;
}

const access = (visibility: string, joinPolicy = "invite") => ({
  visibility,
  joinPolicy,
});

/** すべてのハンドラと、止まる側。1 つのハンドラが中身で分かれるときは行を分ける。 */
const CASES: readonly Case[] = [
  { file: "index.ts", method: "POST", side: "hosting", body: { title: "x" } },
  { file: "submit-targets.ts", method: "GET", side: "participation" },
  { file: "[id].ts", method: "PATCH", side: "hosting", body: { title: "x" } },
  ...[
    { archived: false },
    { gistClone: true },
    { nameHint: "例" },
    { regenerateInvite: true },
    access("unlisted"),
    access("public", "open"),
    // 狭める項目に、狭めない項目を混ぜても通さない。
    { archived: true, title: "x" },
    { ...access("members"), archived: false },
  ].map(
    (body) =>
      ({ file: "[id].ts", method: "PATCH", side: "hosting", body }) as const
  ),
  ...[{ archived: true }, { gistClone: false }, access("members")].map(
    (body) =>
      ({
        file: "[id].ts",
        method: "PATCH",
        side: "participation",
        body,
      }) as const
  ),
  { file: "[id].ts", method: "DELETE", side: "participation" },
  { file: "[id]/report.ts", method: "POST", side: "participation" },
  { file: "[id]/name.ts", method: "PUT", side: "participation" },
  { file: "[id]/join.ts", method: "POST", side: "participation" },
  { file: "[id]/duplicate.ts", method: "POST", side: "hosting" },
  { file: "[id]/gist-clone.ts", method: "GET", side: "hosting" },
  { file: "[id]/submissions.ts", method: "GET", side: "participation" },
  {
    file: "[id]/feedback/[feedbackId].ts",
    method: "DELETE",
    side: "participation",
  },
  {
    file: "[id]/feedback/[feedbackId]/report.ts",
    method: "POST",
    side: "participation",
  },
  { file: "[id]/removals/[userId].ts", method: "DELETE", side: "hosting" },
  {
    file: "[id]/members/[userId].ts",
    method: "PUT",
    side: "hosting",
    body: { role: "host" },
  },
  {
    file: "[id]/members/[userId].ts",
    method: "PUT",
    side: "participation",
    body: { role: "member" },
  },
  { file: "[id]/members/[userId].ts", method: "DELETE", side: "participation" },
  { file: "[id]/collections/index.ts", method: "POST", side: "hosting" },
  { file: "[id]/collections/index.ts", method: "PUT", side: "hosting" },
  { file: "[id]/collections/[cid].ts", method: "PATCH", side: "hosting" },
  {
    file: "[id]/collections/[cid]/entries/index.ts",
    method: "PUT",
    side: "hosting",
  },
  {
    file: "[id]/collections/[cid].ts",
    method: "DELETE",
    side: "participation",
  },
  {
    file: "[id]/collections/[cid]/lesson.ts",
    method: "GET",
    side: "participation",
    signedOut: 404,
  },
  { file: "[id]/collections/[cid]/reveal.ts", method: "POST", side: "hosting" },
  { file: "[id]/collections/[cid]/show.ts", method: "PUT", side: "hosting" },
  {
    file: "[id]/collections/[cid]/results.ts",
    method: "POST",
    side: "hosting",
  },
  {
    file: "[id]/collections/[cid]/results.ts",
    method: "DELETE",
    side: "participation",
  },
  {
    file: "[id]/collections/[cid]/entries/index.ts",
    method: "POST",
    side: "participation",
  },
  {
    file: "[id]/collections/[cid]/entries/[sketchId].ts",
    method: "DELETE",
    side: "participation",
  },
  {
    file: "[id]/collections/[cid]/entries/[sketchId]/award.ts",
    method: "PUT",
    side: "hosting",
  },
  {
    file: "[id]/collections/[cid]/entries/[sketchId]/feedback.ts",
    method: "GET",
    side: "participation",
  },
  {
    file: "[id]/collections/[cid]/entries/[sketchId]/feedback.ts",
    method: "POST",
    side: "participation",
  },
];

const label = ({ file, method, body }: Case) =>
  `${method} ${file} ${body === undefined ? "" : JSON.stringify(body)}`;

let sql: ReturnType<typeof migratedSqlite>;
let studio: string;
let collection: string;

async function call(
  { file, method, body }: Omit<Case, "side">,
  params: Record<string, string> = {}
): Promise<Response> {
  const route = (await import(
    /* @vite-ignore */ new URL(file, API).href
  )) as Record<string, APIRoute>;
  const url = new URL("/api/studios", String(env.PUBLIC_WEB_ORIGIN));
  const request = new Request(url, {
    method,
    headers: { Origin: url.origin },
    body: method === "GET" ? null : JSON.stringify(body ?? {}),
  });
  const handler = route[method];
  if (handler === undefined) throw new Error(`${file} に ${method} が無い`);
  return (await handler({
    request,
    url,
    params: {
      id: studio,
      cid: collection,
      sketchId: OWN_SKETCH,
      userId: String(MEMBER),
      feedbackId: "feedback00000001",
      ...params,
    },
  } as unknown as Parameters<APIRoute>[0])) as Response;
}

async function errorOf(response: Response): Promise<string | undefined> {
  const text = await response.clone().text();
  try {
    return (JSON.parse(text) as { error?: string }).error;
  } catch {
    return undefined;
  }
}

function setPhases(participation: Environment, hosting: Environment) {
  vi.spyOn(phases, "phaseOf").mockImplementation((feature) =>
    feature === "studioParticipation"
      ? participation
      : feature === "studioHosting"
        ? hosting
        : "production"
  );
}

beforeEach(async () => {
  // 提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する (#1168)。
  setPhases("production", "production");
  viewer = HOST;
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at) VALUES
       (1,'host',1,1),(2,'member',1,1),(3,'outsider',1,1)`
  );
  const DB = asD1(sql);
  const limiter = { limit: async () => ({ success: true }) };
  Object.assign(env, environmentOrigins("production"), {
    DB,
    DEVELOPER_GITHUB_IDS: "1",
    REPORT_RATE_LIMITER: limiter,
    FEEDBACK_RATE_LIMITER: limiter,
  });
  studio = (await createStudio(DB, HOST, { title: "授業", description: "" }, 1))
    .studio.id;
  sql.exec(
    `INSERT INTO studio_members (studio_id,user_id,role,joined_at)
       VALUES ('${studio}',${MEMBER},'member',1)`
  );
  const { parseCollectionInput } = await import("../src/lib/studios/input");
  const created = await createCollection(
    DB,
    studio,
    HOST,
    parseCollectionInput(
      { title: "第 1 回", draft: false },
      String(env.PUBLIC_WEB_ORIGIN)
    ),
    1
  );
  collection = created?.id ?? "";
  sql.exec(
    `INSERT INTO sketches (id,owner_id,title,visibility,gist_id,current_revision,created_at,updated_at)
       VALUES ('${OWN_SKETCH}',${MEMBER},'作品','unlisted','g1','${"a".repeat(40)}',1,1),
              ('${HOST_SKETCH}',${HOST},'見本','unlisted','g2','${"b".repeat(40)}',1,1)`
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

it("スタジオの API はどれも、止まる側を決めてある", async () => {
  const expected = new Set(CASES.map((c) => `${c.method} ${c.file}`));
  const actual = new Set<string>();
  for (const file of readdirSync(API, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    const route = (await import(
      /* @vite-ignore */ new URL(file, API).href
    )) as Record<string, unknown>;
    for (const [name, value] of Object.entries(route))
      if (typeof value === "function") actual.add(`${name} ${file}`);
  }
  expect([...actual].sort()).toEqual([...expected].sort());
});

describe("段階と API", () => {
  it.each(CASES.map((c) => [label(c), c] as const))(
    "%s",
    async (_label, target) => {
      // 今の段階 (どちらも一般公開) では、公開判定で断らない。
      expect(await errorOf(await call(target))).not.toBe("studio_unavailable");

      // 主催だけを戻す。開発者に指定された人でも本番では使えない。
      setPhases("production", "beta");
      const hosting = await call(target);
      if (target.side === "hosting") {
        expect(hosting.status).toBe(403);
        expect(await errorOf(hosting)).toBe("studio_unavailable");
        expect(hosting.headers.get("cache-control")).toContain("no-store");
      } else {
        expect(await errorOf(hosting)).not.toBe("studio_unavailable");
      }

      // 参加側を戻すと、主催の段階がどうであっても全部止まる。
      setPhases("beta", "production");
      const closed = await call(target);
      expect(closed.status).toBe(403);
      expect(await errorOf(closed)).toBe("studio_unavailable");
      expect(closed.headers.get("cache-control")).toContain("no-store");

      // 未ログインには今までどおりログインを求める。ページと同じ範囲を返す読み取りだけは、
      // 見えないスタジオと区別しない (404)。
      viewer = 0;
      expect((await call(target)).status).toBe(target.signedOut ?? 401);
    }
  );
});

describe("主催だけを戻した間", () => {
  const entries = {
    file: "[id]/collections/[cid]/entries/index.ts",
    method: "POST",
  };
  beforeEach(() => setPhases("production", "beta"));

  it("メンバーは提出と取り下げを続けられ、主催のピックは断る", async () => {
    viewer = MEMBER;
    const submitted = await call({ ...entries, body: { sketch: OWN_SKETCH } });
    expect(submitted.status).toBe(200);
    expect(
      (
        await call({
          file: "[id]/collections/[cid]/entries/[sketchId].ts",
          method: "DELETE",
        })
      ).status
    ).toBe(200);

    viewer = HOST;
    const pick = await call({ ...entries, body: { sketch: HOST_SKETCH } });
    expect(pick.status).toBe(403);
    expect(await errorOf(pick)).toBe("studio_unavailable");
    expect(sql.prepare("SELECT * FROM studio_entries").all()).toHaveLength(0);
  });

  it("主催はメンバーを外す・受付を閉じる・削除するを続けられる", async () => {
    expect(
      (await call({ file: "[id]/members/[userId].ts", method: "DELETE" }))
        .status
    ).toBe(200);
    expect(
      (
        await call({
          file: "[id].ts",
          method: "PATCH",
          body: { archived: true },
        })
      ).status
    ).toBe(200);
    expect((await call({ file: "[id].ts", method: "DELETE" })).status).toBe(
      200
    );
  });

  it("提出先の一覧は、メンバーのスタジオだけを返す", async () => {
    const count = async (id: number) => {
      viewer = id;
      const response = await call({ file: "submit-targets.ts", method: "GET" });
      return ((await response.json()) as { studios: unknown[] }).studios.length;
    };
    expect(await count(MEMBER)).toBe(1);
    expect(await count(HOST)).toBe(0);
    setPhases("production", "production");
    expect(await count(HOST)).toBe(1);
  });

  it("断った変更は何も書かない", async () => {
    await call({
      file: "[id].ts",
      method: "PATCH",
      body: { archived: true, title: "書き換え" },
    });
    expect(
      sql.prepare("SELECT title, archived_at FROM studios").get()
    ).toMatchObject({ title: "授業", archived_at: null });
  });

  it("所属と主催の権限は今までどおり別に確かめる", async () => {
    for (const id of [MEMBER, OUTSIDER]) {
      viewer = id;
      for (const target of [
        { file: "[id].ts", method: "PATCH", body: { archived: true } },
        { file: "[id].ts", method: "DELETE" },
        { file: "[id]/collections/[cid].ts", method: "DELETE" },
        { file: "[id]/members/[userId].ts", method: "DELETE" },
      ])
        expect((await call(target)).status).toBe(404);
    }
    const others = await call({ ...entries, body: { sketch: OWN_SKETCH } });
    expect(others.status).toBe(404);
  });
});

it("ページの判定は、閲覧と主催を分けて答える", async () => {
  const request = new Request(String(env.PUBLIC_WEB_ORIGIN) + "/studios");
  expect(await studioAccess(request)).toMatchObject({
    browse: true,
    host: true,
  });
  setPhases("production", "beta");
  expect(await studioAccess(request)).toMatchObject({
    browse: true,
    host: false,
  });
  setPhases("beta", "production");
  expect(await studioAccess(request)).toMatchObject({
    browse: false,
    host: false,
  });
  viewer = 0;
  setPhases("production", "production");
  expect(await studioAccess(request)).toMatchObject({
    session: null,
    browse: true,
    host: false,
  });
});

it("Dev の指定を外れた主催は、自分のスタジオにも入れない", async () => {
  Object.assign(env, environmentOrigins("dev"), {
    P5STAGE_ENVIRONMENT: "dev",
    GITHUB_CLIENT_ID: "client",
    DEV_GITHUB_CLIENT_SECRET: "dummy",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  const close = { file: "[id].ts", method: "PATCH", body: { archived: true } };
  const request = new Request(String(env.PUBLIC_WEB_ORIGIN) + "/studios");
  expect((await studioAccess(request)).browse).toBe(true);
  env.DEVELOPER_GITHUB_IDS = "9";
  expect((await studioAccess(request)).browse).toBe(false);
  expect(await errorOf(await call(close))).toBe("studio_unavailable");
});
