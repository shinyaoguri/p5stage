/**
 * サイト共通のヘッダー (UI 刷新 U-1 / #163)。
 *
 * ここで確かめるのは 3 つ。一覧と作品ページの**どこからでも同じ道具に届く**こと
 * (戻る・探す・作る)、エディタには載らないこと、そしてログイン欄が**キャッシュに
 * 載る HTML の外で**閲覧者ごとに描かれること — 未ログインなら同意を挟む
 * ログインの入口、ログイン中なら自分のページとログアウト。
 */

import { expect, test, type Page } from "@playwright/test";

/** 種として置いてある作品と作者 (e2e/seed.sql)。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

/** ログインする利用者 (e2e/fake-github/viewer.ts)。 */
const VIEWER = "e2e-user";

/** ヘッダーを持つページ。 */
const PAGES_WITH_HEADER = [
  "/",
  "/search?q=" + encodeURIComponent("公開スケッチ"),
  "/@e2e-author",
  "/tags/e2e-tag",
  SKETCH_PATH,
];

function siteHeader(page: Page) {
  return page.locator("header.site-header");
}

/** ログイン欄が状態を引き終えるまで待つ。 */
async function accountReady(page: Page): Promise<void> {
  await expect(page.locator("#site-account[data-ready='true']")).toBeAttached();
}

test.describe("サイト共通のヘッダー", () => {
  for (const path of PAGES_WITH_HEADER) {
    test(`${path} にロゴ・検索・作るが並ぶ`, async ({ page }) => {
      await page.goto(path);

      const header = siteHeader(page);
      await expect(
        header.getByRole("link", { name: "p5stage" })
      ).toHaveAttribute("href", "/");
      await expect(header.getByRole("searchbox")).toBeVisible();
      await expect(
        header.getByRole("link", { name: "スケッチを作る" })
      ).toHaveAttribute("href", "/edit");
      // 検索欄はページに 1 つだけ (本文に残っていると id も役割も重なる)。
      await expect(page.getByRole("searchbox")).toHaveCount(1);
    });
  }

  test("エディタには載らない (自分の操作系を持つ)", async ({ page }) => {
    await page.goto("/edit");
    await expect(page.locator("#editor")).toBeVisible();
    await expect(siteHeader(page)).toHaveCount(0);
  });

  test("作品ページのヘッダーから検索できる", async ({ page }) => {
    await page.goto(SKETCH_PATH);

    await siteHeader(page).getByRole("searchbox").fill("公開スケッチ");
    await siteHeader(page).getByRole("button", { name: "検索" }).click();

    await expect(page).toHaveURL(
      `/search?q=${encodeURIComponent("公開スケッチ")}`
    );
    // 打った語はヘッダーの検索欄に残る。
    await expect(siteHeader(page).getByRole("searchbox")).toHaveValue(
      "公開スケッチ"
    );
    await expect(page.getByRole("link", { name: PUBLIC_TITLE })).toBeVisible();
  });

  test("未ログインなら、ログインは同意を挟んでから認可へ進む", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);

    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();

    // 要件 3.6: エディタから入るときと同じ説明を出す。
    const consent = page.locator("#login-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("全 Gist");
    await expect(consent).toContainText("p5stage で作成した Gist だけ");
    // 戻り先として今のページ (/) を next に載せる。
    await expect(consent.locator("a.account-consent-proceed")).toHaveAttribute(
      "href",
      "/api/auth/login?next=%2F"
    );
  });

  test("ログイン中は自分のページとログアウトが出て、ログアウトできる", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);
    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();
    await page.locator("#login-consent .account-consent-proceed").click();

    // 認可から戻る先はログインを始めたページ (next)。そのままヘッダーを見る。
    await expect(page).toHaveURL(/\/$/);
    await accountReady(page);

    const toggle = siteHeader(page).getByRole("button", {
      name: `アカウントのメニュー (${VIEWER})`,
    });
    await toggle.click();

    const mine = siteHeader(page).getByRole("link", { name: "自分のページ" });
    await expect(mine).toHaveAttribute("href", `/@${VIEWER}`);
    // 同じタブで開く (外へ出る道ではない)。
    await expect(mine).not.toHaveAttribute("target", "_blank");

    await siteHeader(page).getByRole("button", { name: "ログアウト" }).click();
    await expect(
      siteHeader(page).getByRole("button", { name: "ログイン" })
    ).toBeVisible();
  });
});
