/** Dev と開放前の Beta の入口 (#1189 / #1249)。指定した開発者だけを Astro へ渡し、それ以外は何も見せない。 */
import { environmentOrigins, type Environment } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  blockUnreleasedRequest,
  clientSecretName,
} from "../src/lib/http/environment";
import { devGate, markDevResponse } from "../src/lib/release/dev-gate";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
} from "../src/lib/session/cookie";
import { deriveTokenKey } from "../src/lib/session/crypto";
import { createSession } from "../src/lib/session/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));

const DEVELOPER = 12;
const OTHER = 34;
const dev = environmentOrigins("dev");
const web = dev.PUBLIC_WEB_ORIGIN;

let db: ReturnType<typeof migratedSqlite>;
let cookies: Record<number, string>;

function setup(name: Environment) {
  for (const key of Object.keys(env)) if (key !== "DB") delete env[key];
  Object.assign(env, environmentOrigins(name), {
    GITHUB_CLIENT_ID: "test-client",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
    // 管理者は開発者を兼ねない (ADR 1136)。
    ADMIN_GITHUB_IDS: String(OTHER),
  });
  if (name !== "production") env.P5STAGE_ENVIRONMENT = name;
  env[clientSecretName(env.P5STAGE_ENVIRONMENT)] = "dummy";
  if (name === "dev") env.DEVELOPER_GITHUB_IDS = String(DEVELOPER);
}

beforeEach(async () => {
  db = migratedSqlite();
  env.DB = asD1(db);
  setup("dev");
  const key = await deriveTokenKey("dummy");
  cookies = {};
  for (const id of [DEVELOPER, OTHER]) {
    const raw = await createSession(
      env.DB as D1Database,
      key,
      { id, login: "user" + id, avatarUrl: null },
      "dummy",
      Date.now()
    );
    cookies[id] = SESSION_COOKIE + "=" + raw;
  }
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

/** Worker の入口と同じ順。null なら Astro へ渡る。 */
async function enter(
  url: string,
  as: number | null = null,
  init: RequestInit = {}
) {
  const headers = new Headers(init.headers);
  if (as !== null) headers.set("Cookie", cookies[as]!);
  const request = new Request(new URL(url, web), { ...init, headers });
  return blockUnreleasedRequest(request, env) ?? (await devGate(request, env));
}

const PAGES = [
  "/",
  "/edit",
  "/explore",
  "/@a/b",
  "/admin",
  "/_astro",
  "/stages",
];
const APIS: [string, string][] = [
  ["GET", "/api/sketches/live"],
  ["POST", "/api/sketches"],
  ["GET", "/api/health"],
  ["GET", "/api/admin/stats"],
  ["PUT", "/api/stages/abc"],
];

describe("Dev の本体", () => {
  it("指定した開発者はページも API も WebSocket も通す", async () => {
    for (const path of PAGES) expect(await enter(path, DEVELOPER)).toBeNull();
    for (const [method, path] of APIS)
      expect(await enter(path, DEVELOPER, { method })).toBeNull();
    expect(
      await enter("/api/sketches/x/live", DEVELOPER, {
        headers: { Upgrade: "websocket" },
      })
    ).toBeNull();
  });

  it.each([null, OTHER])(
    "開発者でない人 (%s) にはどれも見せない",
    async (as) => {
      for (const path of PAGES) {
        const response = await enter(path, as);
        expect(response?.status, path).toBe(403);
        expect(response?.headers.get("Cache-Control")).toBe(
          "private, no-store"
        );
        expect(response?.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        expect(response?.headers.get("Content-Type")).toContain("text/html");
      }
      for (const [method, path] of APIS) {
        const response = await enter(path, as, { method });
        expect(response?.status, path).toBe(403);
        expect(response?.headers.get("Cache-Control")).toBe(
          "private, no-store"
        );
        expect(await response?.json()).toMatchObject({
          error: "developers_only",
        });
      }
      const socket = await enter("/api/sketches/x/live", as, {
        headers: { Upgrade: "websocket" },
      });
      expect(socket?.status).toBe(403);
    }
  );

  it("空・不正な指定と、期限の切れたセッションでは誰も通さない", async () => {
    for (const ids of [undefined, "", "012", "12, typo", 12]) {
      env.DEVELOPER_GITHUB_IDS = ids;
      expect((await enter("/", DEVELOPER))?.status).toBe(403);
    }
    env.DEVELOPER_GITHUB_IDS = String(DEVELOPER);
    vi.useFakeTimers({
      now: Date.now() + SESSION_MAX_AGE_SECONDS * 1000 + 1,
      toFake: ["Date"],
    });
    expect((await enter("/", DEVELOPER))?.status).toBe(403);
  });

  it("ログインの往復、版の確認、静的ファイルは誰でも通す", async () => {
    for (const path of [
      "/api/auth/login?next=/edit",
      "/api/auth/callback?code=a&state=b",
      "/api/auth/session",
      "/api/revision",
      "/_astro/BaseLayout.B9rR2Cs7.css",
      "/favicon.svg",
    ])
      expect(await enter(path), path).toBeNull();
    expect(
      await enter("/api/auth/logout", null, { method: "POST" })
    ).toBeNull();
    // 同じパスでも、想定した操作だけ。
    for (const [method, path] of [
      ["GET", "/api/auth/logout"],
      ["POST", "/api/revision"],
      ["GET", "/api/auth/other"],
      ["GET", "/_astro/..%2fedit"],
      ["GET", "/api/revision/x"],
    ] as const)
      expect((await enter(path, null, { method }))?.status, path).toBe(403);
  });

  it("robots.txt は、本番と違って検索のクローラもすべて断る", async () => {
    const response = await enter("/robots.txt");
    expect(await response?.text()).toBe("User-agent: *\nDisallow: /\n");
  });

  it("指定を外れた人にも本人の退避だけは残し、所有者の確認へ渡す", async () => {
    for (const path of [
      "/api/sketches/abcdefgh/archive",
      "/api/sketches/abcdefgh/archive/0123",
      "/stages/abcdefgh",
      "/api/stages/abcdefgh",
      "/api/stages/abcdefgh/0123",
    ]) {
      expect(await enter(path, OTHER), path).toBeNull();
      expect((await enter(path))?.status, path).toBe(403);
      expect((await enter(path, OTHER, { method: "POST" }))?.status, path).toBe(
        403
      );
    }
    for (const path of [
      "/stages/new",
      "/stages/a/edit",
      "/api/sketches/a/files",
    ])
      expect((await enter(path, OTHER))?.status, path).toBe(403);
  });

  it("Cast からの preflight だけを、Cookie が無くても通す", async () => {
    const preflight = (origin: string, path = "/api/sketches/a") =>
      enter(path, null, { method: "OPTIONS", headers: { Origin: origin } });
    expect(await preflight(dev.PUBLIC_CAST_ORIGIN)).toBeNull();
    for (const origin of [
      environmentOrigins("production").PUBLIC_CAST_ORIGIN,
      environmentOrigins("beta").PUBLIC_CAST_ORIGIN,
      "https://evil.example",
    ])
      expect((await preflight(origin))?.status, origin).toBe(403);
    expect((await preflight(dev.PUBLIC_CAST_ORIGIN, "/edit"))?.status).toBe(
      403
    );
  });

  it("案内にはログインの導線を出し、URL の中身を HTML として埋め込まない", async () => {
    const anonymous = await (
      await enter('/edit?a="><script>alert(1)</script>&auth=failed')
    )?.text();
    expect(anonymous).toContain("/api/auth/login?next=%2Fedit%3F");
    expect(anonymous).not.toContain("alert(1)</script>");
    expect(anonymous).toContain("ログインできませんでした");
    const other = await (await enter("/", OTHER))?.text();
    expect(other).toContain("ログアウト");
    expect(other).not.toContain("/api/auth/login");
    // 案内からは本体の名前以外を漏らさない。
    expect(other).not.toContain("user" + OTHER);
  });
});

it("素材と Cast のホストは配信だけを開く。Cookie が届かないので本人は見ない", async () => {
  expect(await enter(dev.PUBLIC_ASSETS_ORIGIN + "/a/0123/x.png")).toBeNull();
  expect(await enter(dev.PUBLIC_CAST_ORIGIN + "/?stage=x")).toBeNull();
  for (const origin of [
    "https://p5stage.org",
    "https://beta.p5stage.org",
    "https://cast-beta.p5stage.org",
    "https://unknown-dev.p5stage.org",
    "https://preview-dev.p5stage.org",
  ])
    expect((await enter(origin + "/", DEVELOPER))?.status, origin).toBe(404);
});

it("設定が揃わない Dev は、開発者にも開かない", async () => {
  env.DEV_GITHUB_CLIENT_SECRET = "";
  expect((await enter("/", DEVELOPER))?.status).toBe(503);
});

describe("Beta の本体", () => {
  const beta = environmentOrigins("beta");
  const at = (path: string) => beta.PUBLIC_WEB_ORIGIN + path;
  beforeEach(() => {
    setup("beta");
    env.DEVELOPER_GITHUB_IDS = String(DEVELOPER);
  });

  it.each([undefined, "", "false", "TRUE", true])(
    "BETA_OPEN が %j の間は、開発者だけを通す",
    async (open) => {
      env.BETA_OPEN = open;
      for (const path of PAGES) {
        expect(await enter(at(path), DEVELOPER), path).toBeNull();
        for (const as of [null, OTHER]) {
          const response = await enter(at(path), as);
          expect(response?.status, path).toBe(403);
          expect(await response?.text()).toContain("p5stage Beta は開発者専用");
        }
      }
      for (const [method, path] of APIS)
        expect((await enter(at(path), OTHER, { method }))?.status).toBe(403);
      expect(await enter(at("/api/auth/login"))).toBeNull();
      // 作品は本番にあるので、Dev のような退避の例外は要らない。
      expect(
        (await enter(at("/api/sketches/abcdefgh/archive"), OTHER))?.status
      ).toBe(403);
      const page = markDevResponse(
        new Request(at("/explore")),
        new Response("x", { headers: { "Cache-Control": "public" } }),
        env
      );
      expect(page.headers.get("Cache-Control")).toBe("private, no-store");
    }
  );

  it("開放した後は誰でも通し、応答にも触らない", async () => {
    env.BETA_OPEN = "true";
    for (const path of PAGES) expect(await enter(at(path)), path).toBeNull();
    const page = new Response("x", { headers: { "Cache-Control": "public" } });
    expect(markDevResponse(new Request(at("/")), page, env)).toBe(page);
  });
});

it("本番はこの入口を通らない", async () => {
  setup("production");
  const request = new Request("https://p5stage.org/");
  expect(await devGate(request, env)).toBeNull();
  const page = new Response("x", { headers: { "Cache-Control": "public" } });
  expect(markDevResponse(request, page, env)).toBe(page);
});

it("Dev の本体の応答は共有キャッシュと検索に載せず、静的ファイルと WebSocket は触らない", () => {
  const page = () =>
    new Response("x", { headers: { "Cache-Control": "public, max-age=60" } });
  const marked = markDevResponse(new Request(web + "/explore"), page(), env);
  expect(marked.headers.get("Cache-Control")).toBe("private, no-store");
  expect(marked.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  for (const url of [
    web + "/_astro/a.js",
    dev.PUBLIC_ASSETS_ORIGIN + "/a/0123/x.png",
  ]) {
    const response = page();
    expect(markDevResponse(new Request(url), response, env)).toBe(response);
  }
  const socket = { status: 101, headers: new Headers() } as Response;
  expect(markDevResponse(new Request(web + "/api/x"), socket, env)).toBe(
    socket
  );
});
