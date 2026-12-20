/**
 * ログイン導線と認証エンドポイントの回帰テスト (Phase 2-1)。
 *
 * ここは**認可の手前と、経路を踏んでいない要求の扱い**を見る。認可から戻って
 * ログインが成立するまでの通しは `flow.spec.ts` の担当 (Phase 2-7)。
 *
 * ここで実ブラウザ / 実 Worker でしか確かめられないのは 3 つ。
 *
 * - `gist` scope の意味を、認可へ送り出す前に画面へ出していること (要件 3.6 の義務)
 * - Worker が実際に返す `Set-Cookie` が `__Host-` の要件を満たしていること (ADR 0008)。
 *   属性を 1 つ落とすとサブドメインから cookie を上書きできてしまう
 * - 状態を変えるエンドポイントが、実行オリジン (same-site) からの要求を弾くこと
 *
 * 弾かれる要求に**ボディを付けない**のは、`wrangler dev` の都合。ボディを読まないまま
 * 403 で捨てる要求が続くと、CI (ubuntu) の `wrangler dev` が本文の無い `✘ [ERROR]` を
 * 出して落ちる (手元の macOS では再現しない)。ここで確かめたいのは `Content-Type` の
 * 種類で Astro の保護の効き方が変わることなので、ヘッダだけで足りる。
 */

import { expect, test } from "@playwright/test";

import { openAccountMenu, openEditor } from "./helpers";
import { FAKE_GITHUB_ORIGIN, PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";

/** `__Host-` プレフィックスが成立する条件。1 つでも欠けるとブラウザが受け取らない。 */
const HOST_COOKIE_ATTRIBUTES = ["Path=/", "Secure", "HttpOnly", "SameSite=Lax"];

test.describe("ログインの導線", () => {
  test("未ログインでもメニューは開き、中にログインのボタンがある", async ({
    page,
  }) => {
    await openEditor(page);

    // 開閉ボタンはログインの有無で出入りしない (#87 の段階 2)。押す場所が
    // ログインの前後で動くと、覚え直しになる。
    await openAccountMenu(page);

    await expect(page.locator("#login")).toBeVisible();
    // 誰かとしてログインしている印は出ていない — 状態が取り違えられていない。
    await expect(page.locator("#logout")).toBeHidden();
    await expect(page.locator("#account-login-name")).toBeHidden();
  });

  test("認可へ送り出す前に gist 権限の意味を見せる", async ({ page }) => {
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();

    // 要件 3.6: 「全 Gist への書き込み権限になること」と
    // 「操作対象をこの環境の台帳に限ること」の両方が要る。
    const consent = page.locator("#login-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("全 Gist");
    await expect(consent).toContainText("本番の作品");
    await expect(consent).toContainText("ローカル");
    await expect(consent).toContainText("退避するには");
    await expect(consent).toContainText("この環境の作品に登録された Gist だけ");

    // ここを押すまで GitHub へは行かない (押した瞬間に飛ばさない)。
    // 戻り先として今のページ (/edit) を next に載せる。
    // 保存前の新規は開いた後に置き場の ID を URL に載せる (ADR 0113 決定 1)。
    await expect(consent.locator("a.account-consent-proceed")).toHaveAttribute(
      "href",
      /^\/api\/auth\/login\?next=%2Fedit(%3Fdraft%3D[\w-]+)?$/
    );
  });

  test("やめると認可へ進まずに閉じる", async ({ page }) => {
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();

    const consent = page.locator("#login-consent");
    await consent.getByRole("button", { name: "やめる" }).click();

    await expect(consent).not.toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/edit");
  });

  /*
   * セッションの応答が遅いときに素早く押した人を守る (#51)。
   *
   * `AccountPanel` は生成時に一度描き、`/api/auth/session` が返ってから描き直す。
   * 描き直しが DOM を捨てて作り直す形だと、**開いていた同意ダイアログごと消える** —
   * 押したのに何も出ないように見える。#90 で器と項目を使い回す形にして直ったが、
   * 既存のテストは `helpers.login()` 経由で `data-ready` を待ってから押すため、
   * 描き直しが元の形に戻っても誰も気付かない。ここだけが**待たずに押す**経路を持つ。
   */
  test("セッションを引き終わる前に押した同意は、引き終わっても開いたまま", async ({
    page,
  }) => {
    /*
     * 「遅い」を待ち時間で作らない。CI の速さで揺れるうえ、押す前に着地してしまえば
     * 競合そのものが起きずテストが意味を失う。こちらが解放するまで返さないルートを挟み、
     * **押した後に必ず着地する**順序を決める (E2E で `page.route` を使うのはここだけ)。
     */
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/auth/session", async (route) => {
      await held;
      await route.continue();
    });

    // ここでは `data-ready` を待たない。待たずに押せることがこのテストの主眼。
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();

    const consent = page.locator("#login-consent");
    await expect(consent).toBeVisible();

    // 押した後にセッションが着地する。描き直しが開いているメニューを巻き込まないこと。
    release();
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    await expect(consent).toBeVisible();
    // 見えているだけでなく、認可へ進むボタンがそのまま押せること。
    await expect(consent.locator("a.account-consent-proceed")).toBeVisible();
  });
});

test.describe("認証エンドポイント", () => {
  test("/api/auth/login は認可画面へ送り、state を __Host- cookie に置く", async ({
    page,
  }) => {
    // 追わずに止める。ここで見たいのは送り先の組み立てで、その先は flow.spec の担当。
    const response = await page.request.get("/api/auth/login", {
      maxRedirects: 0,
    });

    expect(response.status()).toBe(302);

    const location = response.headers()["location"] ?? "";
    const authorize = new URL(location);
    // 宛先は E2E では偽 GitHub に差し替わる (ADR 0013)。本物かどうかではなく、
    // **認可画面の口へ送っていること**を見る。
    expect(authorize.origin).toBe(FAKE_GITHUB_ORIGIN);
    expect(authorize.pathname).toBe("/login/oauth/authorize");
    // 戻り先は**自分のオリジン**。ここが本番のドメインなどに化けると認可から
    // 戻ってこられない (wrangler dev では routes の custom_domain がそう化ける)。
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${WEB_ORIGIN}/api/auth/callback`
    );
    // 要求する権限が増えていないこと (増えるなら同意の文面も直す必要がある)。
    expect(authorize.searchParams.get("scope")).toBe("gist");
    expect(authorize.searchParams.get("state")).not.toBeNull();

    const setCookie = response.headers()["set-cookie"] ?? "";
    expect(setCookie).toContain("__Host-p5stage_oauth_state=");
    for (const attribute of HOST_COOKIE_ATTRIBUTES) {
      expect(setCookie).toContain(attribute);
    }
    // Domain が付くと __Host- の要件を外れ、実行オリジンから触れるようになる。
    expect(setCookie).not.toContain("Domain=");
  });

  test("state が合わない戻りはセッションを作らない", async ({ page }) => {
    // cookie を持たずに callback を叩く = 経路を踏んでいない要求。
    const response = await page.request.get(
      "/api/auth/callback?code=x&state=y",
      { maxRedirects: 0 }
    );

    expect(response.status()).toBe(302);
    expect(response.headers()["location"]).toContain("auth=invalid_state");
    // 失敗したやり取りでセッション cookie が出ていないこと。
    expect(response.headers()["set-cookie"] ?? "").not.toContain(
      "__Host-p5stage_session="
    );
  });

  test("/api/auth/session は未ログインなら user: null を返す", async ({
    page,
  }) => {
    const response = await page.request.get("/api/auth/session");

    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ user: null });
    // 人によって内容が変わるので共有キャッシュに載せない。
    expect(response.headers()["cache-control"]).toContain("no-store");
  });

  test("ログアウトは実行オリジンからの要求を弾く", async ({ page }) => {
    // 実行オリジンは same-site なので、cookie は付いてしまう。
    // SameSite では止まらないぶん、ここで止まらなければ止まる場所が無い (ADR 0008)。
    const response = await page.request.post("/api/auth/logout", {
      headers: { Origin: PREVIEW_ORIGIN, "Sec-Fetch-Site": "same-site" },
    });

    expect(response.status()).toBe(403);
  });

  test("JSON の要求は Astro の保護を素通りするので、自前のガードで弾く", async ({
    page,
  }) => {
    // Astro 組み込みの CSRF 保護 (security.checkOrigin) が Origin を見て弾くのは、
    // **フォーム系の Content-Type か、Content-Type が無い要求だけ**
    // (`astro/dist/core/app/origin-check.js`)。`application/json` は素通りする。
    // これから増える API は JSON で叩くので、実質そこを守るのは自前のガードだけになる。
    const response = await page.request.post("/api/auth/logout", {
      headers: {
        Origin: PREVIEW_ORIGIN,
        "Content-Type": "application/json",
      },
    });

    expect(response.status()).toBe(403);
  });

  test("Origin を伏せた same-site の JSON も弾く", async ({ page }) => {
    // `Origin` が無ければ Astro は同一オリジンと区別できない。`Sec-Fetch-Site` まで
    // 見ているのは自前のガードだけなので、ここが落ちると止める場所が無くなる。
    const response = await page.request.post("/api/auth/logout", {
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "same-site",
      },
    });

    expect(response.status()).toBe(403);
  });

  test("ログアウトは本体オリジンからなら通る", async ({ page }) => {
    // 本体オリジンのページの中から呼べれば、ブラウザが Origin と Sec-Fetch-Site を
    // 正しく付ける。エディタである必要は無いので、軽いトップページで足りる
    // (Monaco を読み込む必要が無いぶん速く、CI での揺れも小さい)。
    await page.goto("/");

    const status = await page.evaluate(async () => {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      return response.status;
    });

    expect(status).toBe(200);
  });
});
