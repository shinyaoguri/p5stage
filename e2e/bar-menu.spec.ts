/**
 * 帯の右端のメニュー (components/BarMenu.astro / styles/bar-menu.css) が、背の低い画面でも
 * 最後の項目まで届くこと (#672)。
 *
 * スマホの横向き (844×390) では、ログイン中のメニュー (サイトの群・アカウントの節・
 * エディタの設定・ログアウト) が表示領域の高さを超える。器は `position: fixed` なので、
 * 器の外 (ページ) をスクロールしても動かない。器の高さを帯の下から表示領域の下端までに
 * 抑え、内側 (`.menu-body`) を縦にスクロールさせる。枠の SVG は外の器に付いたまま
 * (ADR 0154)。
 *
 * CSS は実ブラウザでしか確かめられない (vitest は DOM を持たない) のでここに置く。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { openAccountMenu, openEditor, login, settingsDrawer } from "./helpers";

const menu = (page: Page): Locator => page.locator("#account-menu");

/** 器の下端が表示領域の内側にあるか。 */
async function menuFitsViewport(page: Page): Promise<boolean> {
  return menu(page).evaluate(
    (element) =>
      element.getBoundingClientRect().bottom <= window.innerHeight + 0.5
  );
}

/** 器の内側がスクロールしているか (中身が器より背が高いか)。 */
function menuScrolls(page: Page): Promise<boolean> {
  return menu(page)
    .locator(":scope > .menu-body")
    .evaluate((element) => element.scrollHeight > element.clientHeight);
}

/** 要素の上端と下端が表示領域の内側にあるか。 */
async function inViewport(page: Page, locator: Locator): Promise<boolean> {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) return false;
  return box.y >= 0 && box.y + box.height <= viewport.height + 0.5;
}

test.describe("帯の右端のメニューの高さ (#672)", () => {
  test.beforeEach(async ({ page }) => {
    await openEditor(page);
    await login(page);
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();
  });

  test("横向き (844×390) でも表示領域に収まり、内側をスクロールして設定を開ける", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openAccountMenu(page);

    // 中身は表示領域より背が高いので、器の内側がスクロールする。
    expect(await menuFitsViewport(page)).toBe(true);
    expect(await menuScrolls(page)).toBe(true);

    // 最後の項目 (ログアウト) まで、器の内側のスクロールで表示領域に入る。
    const logout = menu(page).locator("#logout");
    await logout.scrollIntoViewIfNeeded();
    expect(await inViewport(page, logout)).toBe(true);

    // 設定の項目も同じくスクロールで届き、押すと設定が開く。
    const settings = page.locator("#settings-toggle");
    await settings.scrollIntoViewIfNeeded();
    expect(await inViewport(page, settings)).toBe(true);
    await settings.click();
    await expect(settingsDrawer(page)).toBeVisible();
  });

  for (const viewport of [
    { name: "縦向き (390×844)", width: 390, height: 844 },
    { name: "PC (1280×800)", width: 1280, height: 800 },
  ]) {
    test(`${viewport.name}では従来どおり全体が出て、スクロールしない`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openAccountMenu(page);

      expect(await menuFitsViewport(page)).toBe(true);
      expect(await menuScrolls(page)).toBe(false);
      expect(await inViewport(page, menu(page).locator("#logout"))).toBe(true);
    });
  }
});

test.describe("帯の右端のメニューの枠と閉じ方 (ADR 0154)", () => {
  test("ほかのメニューと同じ SVG の枠で開き、閉じると短く薄くなって消える", async ({
    page,
  }) => {
    await openEditor(page);
    await openAccountMenu(page);

    // 枠は SVG (drawFrame) で、CSS の枠 (JS が無いときの代わり) は付かない。
    await expect(menu(page).locator(":scope > svg.frame")).toBeAttached();
    await expect(menu(page)).toHaveCSS("border-top-width", "0px");

    const toggle = page.locator("#account-menu-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const result = await menu(page).evaluate(async (panel) => {
      const start = performance.now();
      (panel as HTMLElement).hidePopover();
      const expanded = document
        .querySelector("#account-menu-toggle")
        ?.getAttribute("aria-expanded");
      const stillDrawn = getComputedStyle(panel).display !== "none";
      while (
        getComputedStyle(panel).display !== "none" &&
        performance.now() - start < 2000
      ) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { expanded, stillDrawn, gone: performance.now() - start };
    });
    // 開閉ボタンの状態は閉じた瞬間に変わり (`beforetoggle`)、描画は薄くなる間だけ残る。
    expect(result.expanded).toBe("false");
    expect(result.stillDrawn).toBe(true);
    expect(result.gone).toBeLessThan(600);
  });

  test("実行 iframe の上を押したときのように窓からフォーカスが外れたら閉じる", async ({
    page,
  }) => {
    await openEditor(page);
    await openAccountMenu(page);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(page.locator("#account-menu-toggle")).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });
});
