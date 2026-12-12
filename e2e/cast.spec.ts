/**
 * cast の顔 (#673 / ADR 0081 決定 1・2)。
 *
 * 本体と同じ Worker の 3 つ目の顔で、ホスト名で振り分ける。E2E は `astro build` +
 * `wrangler dev` で動くので、振り分け・CSP・CORS が本番と同じ形で効く。ここで確かめる約束:
 *
 * - cast のホストでは cast のページだけを出し、本体のホストからは cast のページを出さない
 * - cast のページの CSP は、使い捨ての実行オリジンの iframe と本体の API への接続を許す
 * - 本体の API の CORS は cast のオリジンにだけ開く (実行環境には開かない)
 * - ログインは本体へ送り、戻り先を cast のページにできる
 *
 * ログインした後に cast のページが**ログイン中の名前を出すことは確かめない**。手元の
 * `cast.localhost` は本体の `localhost` と別のサイトに扱われ、本体のセッション cookie が
 * cast からの要求に載らない (確かめた)。本番の `cast.p5stage.org` は本体と同じサイトなので
 * 載る (ADR 0081 決定 2 と追記)。
 */

import { expect, test } from "@playwright/test";

import { completeLogin } from "./helpers";
import { CAST_ORIGIN, PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";

test.describe("cast の顔の振り分け", () => {
  test("cast のホストのトップは cast のページを返す", async ({ request }) => {
    const response = await request.get(`${CAST_ORIGIN}/`);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain('id="cast-home"');
  });

  test("本体のホストからは cast のページを出さない", async ({ request }) => {
    for (const path of ["/cast", "/cast/"]) {
      const response = await request.get(`${WEB_ORIGIN}${path}`);
      expect(response.status(), path).toBe(404);
    }
  });

  test("cast のホストからは API と配信物を出さない", async ({ request }) => {
    for (const path of ["/api/auth/session", "/a/x/y", "/cast/"]) {
      const response = await request.get(`${CAST_ORIGIN}${path}`);
      expect(response.status(), path).toBe(404);
    }
  });

  test("cast のホストの robots.txt はすべてのクローラを断る", async ({
    request,
  }) => {
    const response = await request.get(`${CAST_ORIGIN}/robots.txt`);
    expect(await response.text()).toContain("Disallow: /");
  });
});

test.describe("cast のページの CSP", () => {
  test("使い捨ての実行オリジンの iframe と本体の API への接続を許し、ほかへは開かない", async ({
    request,
  }) => {
    const response = await request.get(`${CAST_ORIGIN}/`);
    const csp = response.headers()["content-security-policy"] ?? "";
    const directives = new Map(
      csp.split(";").map((part) => {
        const [name = "", ...values] = part.trim().split(/\s+/);
        return [name, values];
      })
    );
    expect(directives.get("frame-src")).toContain("http://*.localhost:8791");
    expect(directives.get("frame-src")).not.toContain(PREVIEW_ORIGIN);
    expect(directives.get("connect-src")).toContain(WEB_ORIGIN);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  });
});

test.describe("本体の API の CORS", () => {
  test("cast のオリジンの preflight には credentials 付きで答える", async ({
    request,
  }) => {
    const response = await request.fetch(`${WEB_ORIGIN}/api/auth/session`, {
      method: "OPTIONS",
      headers: {
        Origin: CAST_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(response.status()).toBe(204);
    const headers = response.headers();
    expect(headers["access-control-allow-origin"]).toBe(CAST_ORIGIN);
    expect(headers["access-control-allow-credentials"]).toBe("true");
  });

  test("実行環境のオリジンには CORS を開かない", async ({ request }) => {
    const response = await request.get(`${WEB_ORIGIN}/api/auth/session`, {
      headers: { Origin: PREVIEW_ORIGIN },
    });
    expect(response.headers()["access-control-allow-origin"]).toBeUndefined();
  });

  test("実行環境からの状態を変える要求は今までどおり断る", async ({
    request,
  }) => {
    const response = await request.post(`${WEB_ORIGIN}/api/auth/logout`, {
      headers: { Origin: PREVIEW_ORIGIN, "Sec-Fetch-Site": "same-site" },
    });
    expect(response.status()).toBe(403);
  });

  test("cast のページは本体の API を読める", async ({ page }) => {
    await page.goto(`${CAST_ORIGIN}/`);
    // 読めなかったときの文言 (「確かめられませんでした」) にならない。
    await expect(page.locator("#cast-session")).toContainText(
      /ログインしています|ログインしてください/
    );
  });
});

test.describe("cast からのログイン", () => {
  test("本体のログインへ送り、cast のページへ戻る", async ({ page }) => {
    await page.goto(`${CAST_ORIGIN}/`);
    const link = page.locator("#cast-session a");
    await expect(link).toHaveAttribute(
      "href",
      `${WEB_ORIGIN}/api/auth/login?next=${encodeURIComponent(`${CAST_ORIGIN}/`)}`
    );
    await completeLogin(page, () => link.click());
    await page.waitForURL(`${CAST_ORIGIN}/`);
    await expect(page.locator("#cast-home")).toBeVisible();
  });
});
