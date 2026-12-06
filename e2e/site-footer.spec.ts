/**
 * サイト共通のフッターと、ソースの入手経路 (#287 / AGPL 13 条 / ADR 0022)。
 *
 * 確かめるのは 3 つ。
 *
 * 1. 一覧・作品ページ・404 の**どこからでもソースへ辿れる** (13 条の義務の本体)
 * 2. 短いページでもフッターが**画面の下端**にある (本文の途中に浮かない)
 * 3. エディタにはフッターを載せず、**ログインしていなくても**アカウントメニューから
 *    同じ行き先へ辿れる
 */

import { expect, test, type Page } from "@playwright/test";

import { openAccountMenu, openEditor } from "./helpers";

/** ソースの置き場 (apps/web/src/lib/site/source.ts)。 */
const SOURCE_URL = "https://github.com/shinyaoguri/p5stage";

/** フッターを持つページ (種は e2e/seed.sql)。 */
const PAGES_WITH_FOOTER = [
  "/",
  "/explore",
  "/@e2e-author/E2EPublicSketch0",
  "/no-such-page",
];

function siteFooter(page: Page) {
  return page.locator("footer.site-footer");
}

test.describe("サイト共通のフッター", () => {
  for (const path of PAGES_WITH_FOOTER) {
    test(`${path} からソースコードへ辿れる`, async ({ page }) => {
      await page.goto(path);

      const footer = siteFooter(page);
      await expect(footer).toBeVisible();
      await expect(
        footer.getByRole("link", { name: "ソースコード" })
      ).toHaveAttribute("href", SOURCE_URL);
      await expect(
        footer.getByRole("link", { name: "AGPL-3.0" })
      ).toHaveAttribute("href", `${SOURCE_URL}/blob/main/LICENSE`);
      // ページの終わりの合図。サイト内の導線はヘッダーが持つので重ねない (#308)。
      await expect(footer).toContainText(/p5stage\s*© \d{4}/);
      await expect(
        footer.getByRole("link", { name: "作品を見る" })
      ).toHaveCount(0);
    });
  }

  test("短いページでもフッターは画面の下端にある", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/no-such-page");

    const box = await siteFooter(page).boundingBox();
    expect(box).not.toBeNull();
    // 下端が画面の下端に揃い、はみ出してスクロールが生まれてもいない。
    expect(Math.round(box!.y + box!.height)).toBe(800);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight
      )
    ).toBeLessThanOrEqual(0);
  });

  test("広い画面では名前とリンクを 1 段に並べる", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/explore");

    const footer = siteFooter(page);
    const logo = await footer.locator(".site-footer-logo").boundingBox();
    const source = await footer
      .getByRole("link", { name: "ソースコード" })
      .boundingBox();
    expect(logo).not.toBeNull();
    expect(source).not.toBeNull();
    // 縦の中心がほぼ揃う (別の段に落ちていない)。
    expect(
      Math.abs(logo!.y + logo!.height / 2 - (source!.y + source!.height / 2))
    ).toBeLessThan(4);
  });

  test("狭い画面では段に分け、横にはみ出さない", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/explore");

    await expect(siteFooter(page)).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
    ).toBeLessThanOrEqual(0);
  });
});

test.describe("エディタのソースの入手経路", () => {
  test("フッターは載せず、未ログインでもアカウントメニューから辿れる", async ({
    page,
  }) => {
    await openEditor(page);

    await expect(siteFooter(page)).toHaveCount(0);

    await openAccountMenu(page);
    const link = page
      .locator("#account-menu")
      .getByRole("link", { name: "ソースコード (AGPL-3.0)" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", SOURCE_URL);
    // 書きかけの作品を置き去りにしないよう、別のタブで開く。
    await expect(link).toHaveAttribute("target", "_blank");
  });
});
