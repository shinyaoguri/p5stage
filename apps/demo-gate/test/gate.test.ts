import { DEMO_HEADER, DEMO_SLOTS, demoSlot } from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import gate from "../src/index";
import { PASS_COOKIE, edgeMark, issuePass } from "../src/pass";

const PHRASE = "correct-horse-battery-staple";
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
    DEMO_PASSPHRASE: PHRASE,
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
  headers: { Cookie: `a=1; ${PASS_COOKIE}=${await issuePass(PHRASE, now)}` },
});

const login = (phrase: string) => {
  const body = new URLSearchParams({ phrase }).toString();
  return call(`${ORIGIN}/_demo/login`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": String(body.length),
    },
  });
};

describe("通行証が無い要求", () => {
  it.each([
    [`${ORIGIN}/`, "GET"],
    [`${ORIGIN}/api/health`, "GET"],
    [`${ORIGIN}/_demo/login/x`, "GET"],
    ["https://preview-pr12-demo.p5stage.org/", "GET"],
    ["https://preview-pr12-demo.p5stage.org/_demo/login", "GET"],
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

describe("合言葉", () => {
  it("合っていれば、どのデモでも使える通行証を渡す", async () => {
    const response = await login(PHRASE);
    expect(response.status).toBe(303);
    const cookie = response.headers.get("Set-Cookie")!;
    expect(cookie).toContain(`${PASS_COOKIE}=${await edgeMark(PHRASE)}.`);
    expect(cookie).toMatch(/Domain=p5stage\.org;.*Secure; HttpOnly/);
    const headers = { Cookie: cookie.split(";")[0]! };
    expect((await call(`${ORIGIN}/`, { headers })).status).toBe(200);
  });

  it("違えば渡さず、試せる回数も絞る", async () => {
    const wrong = await login("x");
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("Set-Cookie")).toBeNull();
    allowed.login = false;
    expect((await login(PHRASE)).status).toBe(429);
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
    const pass = await issuePass(PHRASE, Date.now());
    const [mark, expires, signature] = pass.split(".");
    for (const value of [
      await issuePass(PHRASE, Date.now() - 91 * day),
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
