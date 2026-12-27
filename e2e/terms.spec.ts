/**
 * 利用規約・プライバシーポリシーと、規約への同意 (#290 / ADR 0045)。
 *
 * E2E は版を入れた状態で回す (`e2e/legal.ts` → `playwright.config.ts` の `--var`)。
 * コードの定数は文面が確定するまで null で、版が無いときに何も出さない・何も止めない
 * ことは単体テストが押さえている (`apps/web/test/legal.test.ts` ほか)。
 *
 * ここで実ブラウザでしか確かめられないのは次のこと。
 *
 * - OAuth のコールバックが、未同意の人を同意の画面へ送り、戻り先を `next` で引き継ぐ
 * - 同意の画面を素通りしても、作品を生む書き込みで止まり、エディタのダイアログから
 *   同意すると同じ保存がやり直されて通る
 * - 同意は人に残り、次のログインからは同意の画面を挟まない
 * - 止める 5 つのエンドポイントが、どれも同意の前は `terms_required` で断り、同意の後は断らない
 *
 * 未同意の人は**使い捨ての利用者** (`loginAsFreshViewer`) で毎回作る。手元の E2E は
 * D1 を実行間で持ち越すので、固定の人では 2 回目の実行から同意済みになる。
 *
 * 派生・取り込み・スタジオへ出すときの**ダイアログ**の経路は踏まない。ダイアログと「同意してから
 * 一度だけやり直す」段取りは保存と同じ部品 (`terms-dialog.ts` の `confirmTerms` と
 * `terms-required.ts` の `retryAfterTerms`) で、入口ごとの応答の読み方とやり直しは
 * 単体テスト (`apps/web/test/terms-required.test.ts`) が押さえている。ここでは
 * サーバがその 4 つのエンドポイントでも断ることを、API を直に叩いて確かめるに留める。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  acceptOnTermsPage,
  accountMenuToggle,
  completeLogin,
  logout,
  loginAsFreshViewer,
  openAccountMenu,
  openEditor,
  saveState,
  setProjectName,
  useFreshViewer,
} from "./helpers";
import {
  CONTACT_EMAIL,
  CONTACT_GITHUB_URL,
} from "../apps/web/src/lib/legal/contact";
import {
  E2E_PRIVACY_VERSION,
  E2E_TERMS_VERSION,
  TERMS_ACCEPT_PATH,
} from "./legal";
import { WEB_ORIGIN } from "./origins";

/** 同意の画面。 */
function acceptPage(page: Page) {
  return page.locator("#terms-accept-page");
}

/** 同意を求めるダイアログ (エディタの書き込みが断られたとき)。 */
function termsDialog(page: Page) {
  return page.locator("dialog#terms-dialog");
}

/**
 * 止める書き込みのエンドポイント (`requireTermsAccepted` を通すもの)。同意の判定は
 * ログインの直後に置いてあるので、ID や本文の形を見る前に断る。同意の後は、その先の検査で
 * それぞれの理由 (404・400) で断られる — **`terms_required` ではなくなる**ことを見る。
 *
 * 本文は付けない (弾かれる要求に本文を付けない — `sketches.spec.ts` と同じ事情)。
 */
const GATED_WRITES = [
  { method: "POST", path: "/api/sketches" },
  { method: "PUT", path: "/api/sketches/AAAAAAAAAAAAAAAA/files" },
  { method: "POST", path: "/api/sketches/AAAAAAAAAAAAAAAA/fork" },
  {
    method: "POST",
    path: "/api/studios/AAAAAAAAAAAAAAAA/collections/AAAAAAAAAAAAAAAA/entries",
  },
] as const;

async function callGated(
  page: Page,
  write: (typeof GATED_WRITES)[number]
): Promise<{ status: number; body: unknown }> {
  const response = await page.request.fetch(write.path, {
    method: write.method,
    headers: { Origin: WEB_ORIGIN },
  });
  return {
    status: response.status(),
    body: await response.json().catch(() => null),
  };
}

test.describe("利用規約への同意", () => {
  test("同意せずに保存するとダイアログで尋ね、同意すると同じ保存が通る。次のログインでは尋ねない", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsFreshViewer(page);

    // コールバックは同意の画面へ送り、ログインを始めたエディタを戻り先に持たせる。
    // 保存前の新規は置き場の ID を URL に載せているので、戻り先もそのタブの置き場 (ADR 0113)。
    await expect(acceptPage(page)).toHaveAttribute(
      "data-next",
      /^\/edit(\?draft=[\w-]+)?$/
    );
    await expect(acceptPage(page)).toHaveAttribute(
      "data-terms-version",
      E2E_TERMS_VERSION
    );

    // 同意せずにエディタを開き直す (同意の画面は閲覧を止める壁ではない)。
    await openEditor(page);
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    await setProjectName(page, "同意を挟む保存");
    const refused = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/sketches" &&
        response.request().method() === "POST"
    );
    await page.locator("#save").click();

    // サーバは作品を作らずに断り、エディタは同意のダイアログを出す。
    const response = await refused;
    expect(response.status()).toBe(403);
    expect(await response.json()).toEqual({
      error: "terms_required",
      message: expect.any(String),
      version: E2E_TERMS_VERSION,
    });
    await expect(termsDialog(page)).toBeVisible();
    await expect(termsDialog(page)).toContainText(E2E_TERMS_VERSION);
    await expect(saveState(page)).toHaveAttribute("data-save-status", "error");
    expect(new URL(page.url()).searchParams.get("sketch")).toBeNull();

    // 同意すると、同じ保存 (名前ごと) がやり直されて通る。
    await termsDialog(page).locator(".terms-dialog-accept").click();
    await expect(termsDialog(page)).toHaveCount(0);
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
    expect(new URL(page.url()).searchParams.get("sketch")).not.toBeNull();

    // 同意は人に残る。ログインし直しても同意の画面を挟まず、エディタへ戻る。
    await logout(page);
    await expect(
      accountMenuToggle(page).locator("img.account-avatar")
    ).toHaveCount(0);
    await openAccountMenu(page);
    await page.locator("#login").click();
    const callback = page.waitForResponse(
      (candidate) => new URL(candidate.url()).pathname === "/api/auth/callback"
    );
    await page.locator("#login-consent .account-consent-proceed").click();
    const location = (await callback).headers()["location"] ?? "";
    expect(new URL(location, WEB_ORIGIN).pathname).toBe("/edit");
    await expect(page).toHaveURL((url) => url.pathname === "/edit");
  });

  test("同意の画面で同意すると、ログインを始めたページへ進む", async ({
    page,
  }) => {
    await openEditor(page);
    const login = await loginAsFreshViewer(page);

    await expect(acceptPage(page)).toContainText(login);
    await acceptOnTermsPage(page);

    await expect(page).toHaveURL((url) => url.pathname === "/edit");
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    // 同意済みの人が同意の画面を開き直しても、尋ねずに next へ送る。
    await page.goto(`${TERMS_ACCEPT_PATH}?next=%2Fexplore`);
    await expect(page).toHaveURL((url) => url.pathname === "/explore");
  });

  test("同じ人の同意を別の経路が先に済ませても、ログインは同意の画面を待たずに戻り先へ進む", async ({
    page,
  }) => {
    // 並列の E2E で同じ人の初回ログインが重なったときの競争 (#747) を、決まった順で起こす。
    // コールバックが同意の画面を指した後、同意の画面の要求を止めておき、その間に同じ人の
    // 同意を済ませる (先に同意した別の worker の代わり)。リダイレクトの途中の要求は
    // `page.route` では止まらないので、CDP の Fetch で止める。
    await openEditor(page);
    await useFreshViewer(page);
    const cdp = await page.context().newCDPSession(page);
    const acceptedMeanwhile = new Promise<number>((resolve, reject) => {
      cdp.once("Fetch.requestPaused", (event) => {
        void (async () => {
          const accepted = await page.request.post("/api/terms/acceptances", {
            headers: { Origin: WEB_ORIGIN },
            data: { version: E2E_TERMS_VERSION },
          });
          await cdp.send("Fetch.continueRequest", {
            requestId: event.requestId,
          });
          await cdp.send("Fetch.disable");
          resolve(accepted.status());
        })().catch(reject);
      });
    });
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: `*${TERMS_ACCEPT_PATH}*`, requestStage: "Request" },
      ],
    });
    const termsPage = page.waitForResponse(
      (response) => new URL(response.url()).pathname === TERMS_ACCEPT_PATH
    );

    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();
    await openAccountMenu(page);
    await page.locator("#login").click();
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    expect(await acceptedMeanwhile).toBe(204);
    // 同意の画面は描かれず、戻り先へ送り返された。
    expect((await termsPage).status()).toBe(303);
    await expect(page).toHaveURL((url) => url.pathname === "/edit");
    await expect(accountMenuToggle(page)).toBeVisible();
  });

  test("止める書き込みは同意の前だけ terms_required で断り、古い版への同意は受けない", async ({
    page,
  }) => {
    await openEditor(page);
    await loginAsFreshViewer(page);

    for (const write of GATED_WRITES) {
      const result = await callGated(page, write);
      expect(result, `${write.method} ${write.path}`).toEqual({
        status: 403,
        body: {
          error: "terms_required",
          message: expect.any(String),
          version: E2E_TERMS_VERSION,
        },
      });
    }

    // 今の版と違う版への同意は 409 (古い文面への同意を新しい版に数えない)。
    const stale = await page.request.post("/api/terms/acceptances", {
      headers: { Origin: WEB_ORIGIN },
      data: { version: "1999-01-01" },
    });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: "terms_version_mismatch",
    });
    // 断った同意は記録されていない。
    expect((await callGated(page, GATED_WRITES[0])).status).toBe(403);

    const accepted = await page.request.post("/api/terms/acceptances", {
      headers: { Origin: WEB_ORIGIN },
      data: { version: E2E_TERMS_VERSION },
    });
    expect(accepted.status()).toBe(204);

    // 同意の後は、どのエンドポイントも同意を理由には断らない (その先の検査で 400・404 になる)。
    for (const write of GATED_WRITES) {
      const result = await callGated(page, write);
      expect(result.status, `${write.method} ${write.path}`).not.toBe(403);
      expect(result.body, `${write.method} ${write.path}`).not.toMatchObject({
        error: "terms_required",
      });
    }
  });

  test("未ログインで同意の画面を開くと、規約のページへ送る", async ({
    page,
  }) => {
    const response = await page.request.get(TERMS_ACCEPT_PATH, {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    expect(response.headers()["location"]).toBe("/terms");
  });
});

test.describe("利用規約とプライバシーポリシーのページ", () => {
  test("フッターから辿れて、施行日に版が出る", async ({ page }) => {
    await page.goto("/explore");
    const footer = page.locator("footer.site-footer");

    await expect(footer.locator("#site-footer-terms")).toHaveAttribute(
      "href",
      "/terms"
    );
    await expect(footer.locator("#site-footer-privacy")).toHaveAttribute(
      "href",
      "/privacy"
    );

    await footer.locator("#site-footer-terms").click();
    await expect(page).toHaveURL((url) => url.pathname === "/terms");
    await expect(page.locator("main#terms h1")).toHaveText("利用規約");
    await expect(page.locator("#terms-version")).toHaveText(E2E_TERMS_VERSION);

    await page.goto("/explore");
    await footer.locator("#site-footer-privacy").click();
    await expect(page).toHaveURL((url) => url.pathname === "/privacy");
    await expect(page.locator("main#privacy")).toBeVisible();
    await expect(page.locator("#privacy-version")).toHaveText(
      E2E_PRIVACY_VERSION
    );
  });

  // 運営者名・窓口・管轄の空欄を #708 で埋めた。埋め忘れの印 (`【…】`) が残っていないこと、
  // 窓口が両ページで同じ値 (`lib/legal/contact.ts`) を指すことを確かめる。
  for (const { path, main } of [
    { path: "/terms", main: "main#terms" },
    { path: "/privacy", main: "main#privacy" },
  ]) {
    test(`${path} に空欄が残らず、メールと GitHub の窓口が出る`, async ({
      page,
    }) => {
      await page.goto(path);
      const body = page.locator(main);
      await expect(body).toBeVisible();
      await expect(body).not.toContainText("【");
      await expect(
        body.locator(`a[href="mailto:${CONTACT_EMAIL}"]`).first()
      ).toHaveText(CONTACT_EMAIL);
      await expect(
        body.locator(`a[href="${CONTACT_GITHUB_URL}"]`).first()
      ).toBeVisible();
    });
  }

  test("規約の研究目的の条から、ポリシーの研究用の統計の節へ辿れる", async ({
    page,
  }) => {
    await page.goto("/terms");
    await page.locator('main#terms a[href="/privacy#research-stats"]').click();
    await expect(page).toHaveURL(
      (url) => url.pathname === "/privacy" && url.hash === "#research-stats"
    );
    await expect(page.locator("#research-stats")).toBeVisible();
    // 運営用の Web Analytics は、研究用の統計とは別のものとして公表する (ADR 0126 決定 2)。
    await expect(page.locator("main#privacy")).toContainText(
      "Cloudflare Web Analytics"
    );
  });
});
