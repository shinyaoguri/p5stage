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
 * - 公開段階を戻すと、画面・API・入口が止まり、開いたままの画面は消えない (#1203)。環境 × 段階と
 *   環境 × 相手の環境の総当たりは `apps/web/test/cast-release.test.ts` が見る
 *
 * ログインした後に cast のページが**ログイン中の名前を出すことは確かめない**。手元の
 * `cast.localhost` は本体の `localhost` と別のサイトに扱われ、本体のセッション cookie が
 * cast からの要求に載らない (確かめた)。本番の `cast.p5stage.org` は本体と同じサイトなので
 * 載る (ADR 0081 決定 2 と追記)。
 */

import { expect, test } from "@playwright/test";

import { completeLogin, login } from "./helpers";
import { CAST_ORIGIN, PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";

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

test.describe("Cast の公開判定 (#1203)", () => {
  const policy = (environment: string, phase: string) => ({
    "X-Test-Environment": environment,
    "X-Test-Cast": phase,
    // 制作の段階 (#1168) とは独立に確かめる。
    "X-Test-Editing": "production",
  });

  test("段階が届かなければ、画面は案内だけになり、API は理由を返す", async ({
    page,
    request,
  }) => {
    for (const [environment, phase, open] of [
      ["production", "production", true],
      ["production", "beta", false],
      ["beta", "beta", true],
      ["beta", "dev", false],
      ["dev", "dev", true],
    ] as const) {
      const label = `${environment} / ${phase}`;
      const headers = policy(environment, phase);
      await page.setExtraHTTPHeaders(headers);
      const response = await page.goto(`${CAST_ORIGIN}/`);
      expect(response?.status(), label).toBe(open ? 200 : 403);
      await expect(page.locator("#cast-closed"), label).toHaveCount(
        open ? 0 : 1
      );
      await expect(page.locator("#cast-session"), label).toHaveCount(
        open ? 1 : 0
      );
      if (!open)
        expect(response?.headers()["cache-control"], label).toContain(
          "no-store"
        );

      const api = await request.get(`${WEB_ORIGIN}/api/stages/missing`, {
        headers: { ...headers, Origin: CAST_ORIGIN },
      });
      expect(api.status(), label).toBe(open ? 404 : 403);
      expect(api.headers()["access-control-allow-origin"], label).toBe(
        CAST_ORIGIN
      );
      const session = await request.get(`${WEB_ORIGIN}/api/auth/session`, {
        headers: { ...headers, Origin: CAST_ORIGIN },
      });
      expect(session.status(), label).toBe(200);
    }
  });

  test("段階を戻しても、開いたままの画面は消えず、次の要求から断る。模型は本体で見られる", async ({
    page,
  }) => {
    await page.goto("/edit");
    await login(page);
    const name = "Cast の公開判定";
    const created = await page.request.post("/api/stages", {
      headers: { Origin: WEB_ORIGIN },
      data: { name, visibility: "unlisted", scene: exhibition },
    });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };

    await page.goto(`/stages/${id}`);
    await page.getByRole("link", { name: "Cast で開く" }).click();
    await page.waitForURL(`${CAST_ORIGIN}/?stage=${id}`);
    await expect(page.locator("#cast-stage")).toContainText(name);

    // 段階はブラウザが CORS を判断した後に当てる。ページ全体に足すと、別オリジンへの要求が
    // 知らないヘッダーを理由に送られなくなる。
    const closed = policy("production", "beta");
    await page.route(`${WEB_ORIGIN}/api/stages/${id}`, (route) =>
      route.continue({ headers: { ...route.request().headers(), ...closed } })
    );
    // 開いたままの画面から次の要求を送る。断られた理由は読めて、出ているものは変わらない。
    const refused = await page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: "include" });
      return {
        status: response.status,
        body: (await response.json()) as object,
      };
    }, `${WEB_ORIGIN}/api/stages/${id}`);
    expect(refused).toMatchObject({
      status: 403,
      body: { error: "cast_unavailable" },
    });
    await expect(page.locator("#cast-stage")).toContainText(name);

    // 読み直しからは断る。
    await page.setExtraHTTPHeaders(closed);
    expect((await page.reload())?.status()).toBe(403);
    await expect(page.locator("#cast-closed")).toBeVisible();
    await expect(page.locator("#cast-stage")).toHaveCount(0);

    // 本体では模型を見られて編集もでき、Cast への入口だけが消える。
    expect((await page.goto(`/stages/${id}`))?.status()).toBe(200);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByRole("link", { name: "Cast で開く" })).toHaveCount(
      0
    );
    await page.goto(`/stages/${id}/edit`);
    await expect(page.locator('[data-control="cast"]')).toBeDisabled();
  });

  test("別環境の Cast を名乗る要求には CORS を開かず、書き込みとログインの戻り先も断る", async ({
    request,
  }) => {
    for (const origin of [
      "https://cast.p5stage.org",
      "https://cast-dev.p5stage.org",
      "https://cast-beta.p5stage.org",
    ]) {
      const read = await request.get(`${WEB_ORIGIN}/api/auth/session`, {
        headers: { Origin: origin },
      });
      expect(
        read.headers()["access-control-allow-origin"],
        origin
      ).toBeUndefined();
      const write = await request.post(`${WEB_ORIGIN}/api/stages`, {
        headers: { Origin: origin, "Sec-Fetch-Site": "same-site" },
        data: {},
      });
      expect(write.status(), origin).toBe(403);
      const start = await request.get(
        `${WEB_ORIGIN}/api/auth/login?next=${encodeURIComponent(`${origin}/`)}`,
        { maxRedirects: 0 }
      );
      expect(start.headers()["set-cookie"], origin).not.toContain(
        encodeURIComponent(origin)
      );
    }
  });
});
