/**
 * 運営への支援のページと、導線の置き場所 (#729 / ADR 0111 決定 5・ADR 0143)。
 *
 * 確かめる約束:
 *
 * - フッターの「支援する」から辿れ、行き先は運営の GitHub Sponsors。フッターはログインの
 *   有無で変わらない
 * - 支援しても何も変わらないことを書き、引き換えに何かを渡すと読める語を出さない
 * - 導線はフッターだけ。全面表示の作品ページ (ライブの視聴も同じページ)・エディタには
 *   どこにも無く、スタジオの画面では共通のフッターのほかに無い
 */

import { expect, test, type Page } from "@playwright/test";

import { login, openEditor } from "./helpers";
import { createStudioAsHost } from "./studio-helpers";

/** 運営の GitHub Sponsors (apps/web/src/lib/site/sponsor.ts)。 */
const SPONSORS_URL = "https://github.com/sponsors/shinyaoguri";

/** 支援の導線になるリンク。サイト内のページと、GitHub Sponsors への直接のリンクの両方。 */
const SPONSOR_LINKS = 'a[href^="/sponsor"], a[href*="github.com/sponsors"]';

function footerSponsorLink(page: Page) {
  return page.locator("footer.site-footer").locator(SPONSOR_LINKS);
}

test.describe("運営への支援のページ", () => {
  test("フッターから辿れて、運営の GitHub Sponsors を新しいタブで開く", async ({
    page,
  }) => {
    await page.goto("/explore");
    await footerSponsorLink(page).click();
    await expect(page).toHaveURL((url) => url.pathname === "/sponsor");

    const main = page.locator("main#sponsor");
    await expect(main.locator("h1")).toHaveText("運営を支援する");
    // 行き先は 1 つだけ (ほかの決済や、作者への支援の導線を混ぜない)。
    const links = main.getByRole("link");
    await expect(links).toHaveCount(1);
    await expect(links).toHaveAttribute("href", SPONSORS_URL);
    await expect(links).toHaveAttribute("target", "_blank");
    await expect(links).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("何も変わらないことを書き、お礼は書かない", async ({ page }) => {
    const response = await page.goto("/sponsor");
    // 閲覧者に依らないので、共有キャッシュに載せる。
    expect(response?.headers()["cache-control"]).toContain("s-maxage=60");

    const main = page.locator("main#sponsor");
    await expect(main.locator("#sponsor-no-benefit")).toContainText(
      "支援しても、機能・容量・表示は変わりません。"
    );
    await expect(main.locator("#sponsor-no-benefit")).toContainText(
      "特定の商品やサービスを提供することはありません"
    );
    await expect(main).toContainText(/お金は\s*p5stage\s*を通りません/);
    await expect(main).toContainText("作品の作者には渡りません");
    // 引き換えに読める語 (ADR 0143 決定 1)。
    await expect(main).not.toContainText(/お礼|特典|上乗せ|リターン|見返り/);
  });

  test("フッターはログインの有無で変わらない", async ({ page }) => {
    const footerLinks = async () => {
      await page.goto("/explore");
      await expect(footerSponsorLink(page)).toHaveCount(1);
      return page
        .locator("footer.site-footer a")
        .evaluateAll((links) => links.map((link) => link.outerHTML));
    };
    const anonymous = await footerLinks();

    await openEditor(page);
    await login(page);
    expect(await footerLinks()).toEqual(anonymous);
  });
});

test.describe("支援の導線を置かない画面", () => {
  for (const { name, path } of [
    { name: "作品ページ", path: "/@e2e-author/E2EPublicSketch0" },
    { name: "エディタ", path: "/edit" },
  ]) {
    test(`${name}には、メニューの中にも無い`, async ({ page }) => {
      await page.goto(path);
      // メニューの中身は開く前から HTML にある。アカウントの節が足された後に数える。
      await expect(
        page.locator(".account-panel[data-ready='true']")
      ).toBeAttached();
      await expect(page.locator("#account-menu a").first()).toBeAttached();
      await expect(page.locator(SPONSOR_LINKS)).toHaveCount(0);
    });
  }

  test("スタジオの画面では、共通のフッターのほかに無い", async ({ page }) => {
    const studioId = await createStudioAsHost(page, {
      title: `E2E 支援の導線 ${Date.now()}`,
    });
    for (const path of [
      `/studios/${studioId}`,
      `/studios/${studioId}/settings`,
    ]) {
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      await expect(footerSponsorLink(page)).toHaveCount(1);
      await expect(page.locator(SPONSOR_LINKS)).toHaveCount(1);
    }
  });
});
