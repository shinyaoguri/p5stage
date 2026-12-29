import { DEMO_HEADER, DEMO_SLOTS, demoSlot } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import gate from "../src/index";
import { PASS_COOKIE, edgeMark, issuePass } from "../src/pass";

const SECRET = "client-secret";
const OWNER = 42;
const ORIGIN = "https://pr12-demo.p5stage.org";
const ASSET = `https://assets-pr12-demo.p5stage.org/a/${"0".repeat(64)}/dot.png`;

/** 場所の Worker に届いた要求。 */
let reached: Request[];
let allowed: { login: boolean; open: boolean };
let holding: string;

beforeEach(() => {
  reached = [];
  allowed = { login: true, open: true };
  holding = "pr12-demo";
});

function call(url: string, init?: RequestInit): Promise<Response> {
  const slot = (index: number) => ({
    fetch(request: Request) {
      reached.push(request);
      expect(index).toBe(demoSlot(12));
      return Promise.resolve(
        new Response("ok", { headers: { [DEMO_HEADER]: holding } })
      );
    },
  });
  const env = {
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: SECRET,
    OWNER_GITHUB_ID: String(OWNER),
    LOGIN_RATE_LIMITER: {
      limit: () => Promise.resolve({ success: allowed.login }),
    },
    OPEN_RATE_LIMITER: {
      limit: () => Promise.resolve({ success: allowed.open }),
    },
    ...Object.fromEntries(
      Array.from({ length: DEMO_SLOTS }, (_, i) => [`SLOT_${i}`, slot(i)])
    ),
  } as unknown as Env;
  return gate.fetch(new Request(url, init) as never, env);
}

const withPass = async (now = Date.now()) => ({
  headers: {
    Cookie: `a=1; ${PASS_COOKIE}=${await issuePass(SECRET, now)}; ${PASS_COOKIE}-login=x`,
  },
});

/** ログインを始めて、GitHub へ渡す値とブラウザに残る Cookie を返す。 */
async function begin(url = `${ORIGIN}/_demo/login`, init?: RequestInit) {
  const response = await call(url, init);
  expect(response.status).toBe(302);
  const to = new URL(response.headers.get("Location")!);
  expect(to.origin + to.pathname).toBe(
    "https://github.com/login/oauth/authorize"
  );
  const cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
  return { to, cookie, state: to.searchParams.get("state")! };
}

const back = (state: string, cookie: string, code = "code") =>
  call(
    `https://login-demo.p5stage.org/_demo/callback?${new URLSearchParams({ state, code })}`,
    { headers: { Cookie: cookie } }
  );

/** GitHub の代わり。交換に使われた値を返す。 */
function github(id: number, token: string | null = "token") {
  const exchanged: Record<string, string>[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url === "https://api.github.com/user") {
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${token}` });
      return Promise.resolve(Response.json({ id }));
    }
    expect(url).toBe("https://github.com/login/oauth/access_token");
    exchanged.push(JSON.parse(init.body as string) as Record<string, string>);
    return Promise.resolve(
      Response.json(token ? { access_token: token } : { error: "bad" })
    );
  });
  return exchanged;
}

afterEach(() => vi.unstubAllGlobals());

describe("通行証が無い要求", () => {
  it.each([
    [`${ORIGIN}/`, "GET"],
    [`${ORIGIN}/api/health`, "GET"],
    [`${ORIGIN}/_demo/login/x`, "GET"],
    ["https://preview-pr12-demo.p5stage.org/", "GET"],
    ["https://preview-pr12-demo.p5stage.org/_demo/login", "GET"],
    [`${ORIGIN}/_demo/login`, "POST"],
    ["https://cast-pr12-demo.p5stage.org/", "GET"],
    ["https://assets-pr12-demo.p5stage.org/a/short/dot.png", "GET"],
    [ASSET, "PUT"],
    [`${ORIGIN}/a/${"0".repeat(64)}/dot.png`, "GET"],
  ])("%s (%s) は、場所の Worker を起こさずに断る", async (url, method) => {
    expect((await call(url, { method })).status).toBe(403);
    expect(reached).toHaveLength(0);
  });

  it.each([
    [ASSET, "GET"],
    [`${ORIGIN}/api/sketches`, "OPTIONS"],
  ])("Cookie の載らない %s (%s) は通し、数を絞る", async (url, method) => {
    expect((await call(url, { method })).status).toBe(200);
    allowed.open = false;
    expect((await call(url, { method })).status).toBe(429);
    expect(reached).toHaveLength(1);
  });

  it.each([
    "https://p5stage.org/",
    "https://pr12-dev.p5stage.org/",
    "https://login-demo.p5stage.org/",
    "https://pr0-demo.p5stage.org/",
    "https://prx-demo.p5stage.org/",
    "https://evil-pr12-demo.p5stage.org/",
    "https://pr12-demo.p5stage.org.example.com/",
    "http://pr12-demo.p5stage.org/",
  ])("知らないホスト %s は 404", async (url) => {
    expect((await call(url, await withPass())).status).toBe(404);
    expect(reached).toHaveLength(0);
  });
});

describe("GitHub のログイン", () => {
  it("持ち主なら、どのデモでも使える通行証を渡して、始めた PR へ戻す", async () => {
    const exchanged = github(OWNER);
    const { to, cookie, state } = await begin();
    expect(to.searchParams.has("scope")).toBe(false);
    const response = await back(state, cookie);
    expect(exchanged).toEqual([
      {
        client_id: "client-id",
        client_secret: SECRET,
        code: "code",
        redirect_uri: to.searchParams.get("redirect_uri"),
        code_verifier: cookie.split("=")[1],
      },
    ]);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(`${ORIGIN}/`);
    const [pass, verifier] = response.headers.getSetCookie();
    expect(pass).toContain(`${PASS_COOKIE}=${await edgeMark(SECRET)}.`);
    expect(pass).toMatch(/Domain=p5stage\.org;.*Secure; HttpOnly/);
    expect(verifier).toContain("Max-Age=0");
    const headers = { Cookie: pass!.split(";")[0]! };
    expect((await call(`${ORIGIN}/`, { headers })).status).toBe(200);
  });

  it("ほかの人と、GitHub が断ったものには渡さない", async () => {
    for (const [id, token] of [
      [OWNER + 1, "token"],
      [OWNER, null],
    ] as const) {
      github(id, token);
      const { cookie, state } = await begin();
      const response = await back(state, cookie);
      expect(response.status).toBe(403);
      expect(response.headers.get("Set-Cookie")).toBeNull();
    }
  });

  it("始めたブラウザでなければ、GitHub に聞かずに断る", async () => {
    const exchanged = github(OWNER);
    const { cookie, state } = await begin();
    const other = await begin();
    for (const [given, held, code] of [
      [state, "", "code"],
      [state, other.cookie, "code"],
      [state.replace("12.", "x."), cookie, "code"],
      ["", cookie, "code"],
      [state, cookie, ""],
    ] as const)
      expect((await back(given, held, code)).status).toBe(403);
    expect(exchanged).toHaveLength(0);
  });

  it("試せる回数を絞る", async () => {
    const exchanged = github(OWNER);
    const { cookie, state } = await begin();
    allowed.login = false;
    expect((await back(state, cookie)).status).toBe(429);
    expect(exchanged).toHaveLength(0);
  });

  it("ページを開き直した人は、断らずにログインへ送る", async () => {
    await begin(`${ORIGIN}/explore`, {
      headers: { "Sec-Fetch-Mode": "navigate" },
    });
    expect(reached).toHaveLength(0);
  });
});

describe("通行証", () => {
  it("場所の Worker には、通行証を抜いて渡す", async () => {
    await call(`${ORIGIN}/`, await withPass());
    expect(reached[0]!.headers.get("Cookie")).toBe("a=1");
  });

  it("期限切れと、書き換えたものは通さない", async () => {
    const day = 24 * 60 * 60 * 1000;
    const pass = await issuePass(SECRET, Date.now());
    const [mark, expires, signature] = pass.split(".");
    for (const value of [
      await issuePass(SECRET, Date.now() - 91 * day),
      await issuePass("another", Date.now()),
      `${mark}.${Number(expires) + day}.${signature}`,
      `${mark}.${expires}.`,
      `${mark}..`,
    ])
      expect(
        (
          await call(`${ORIGIN}/`, {
            headers: { Cookie: `${PASS_COOKIE}=${value}` },
          })
        ).status
      ).toBe(403);
    expect(reached).toHaveLength(0);
  });

  it("場所に別の PR が入っていたら、その PR の中身を見せない", async () => {
    holding = "pr17-demo";
    const response = await call(`${ORIGIN}/`, await withPass());
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("PR #12 のデモは今ありません");
  });
});
