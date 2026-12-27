/**
 * サイトのテーマを選ぶ (#1298 / ADR 1298)。
 *
 * 用意したテーマか「自分の色」(背景・文字・主色) を選び、端末ごとに覚える。端末の明暗の
 * 設定には従わない。次に開いたときは描画の前に当てる (lib/csp/pre-paint.ts)。E2E はビルドした
 * ものを配るので、ここで本番と同じ CSS と CSP を見る。色の組み立ての網羅は
 * apps/web/test/theme.test.ts。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  DEFAULT_THEME,
  LEGACY_SCHEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
  themeColors,
  themeLabel,
  type ThemeId,
} from "../apps/web/src/lib/theme";
import {
  openAccountMenu,
  openEditor,
  openSettings,
  settingsDrawer,
} from "./helpers";
import { pickTheme, pickThemeFromFooter, themePanel, themeTile } from "./theme";

/** 用意したテーマの地と文字を、`getComputedStyle` の形にしたもの。 */
function painted(id: ThemeId) {
  const rgb = (hex: string) =>
    `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
  const { bg, fg } = themeColors({ id, custom: null });
  return { page: rgb(bg), text: rgb(fg) };
}

const TEAL = painted("teal");
const LIGHT = painted("light");
const LAVENDER = painted("lavender");

/** ページの地と本文の文字の色。 */
const colors = (page: Page) =>
  page.evaluate(() => ({
    page: getComputedStyle(document.body).backgroundColor,
    text: getComputedStyle(document.body).color,
  }));

const icon = (page: Page) => page.locator('link[rel="icon"]');

test.describe("テーマ", () => {
  test("何も選んでいなければ、端末の明暗によらずティールで描く", async ({
    page,
  }) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto("/explore");
      expect(await colors(page)).toEqual(TEAL);
      await expect(icon(page)).toHaveAttribute("href", "/favicon.svg");
    }
  });

  test("選んだその場で変わり、開き直すと描画の前から当たっている", async ({
    page,
  }) => {
    await page.goto("/explore");
    await pickThemeFromFooter(page, "lavender");
    expect(await colors(page)).toEqual(LAVENDER);

    // DOMContentLoaded の時点で見るので、後から差し替えて一瞬違う色に見えることは無い。
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await colors(page)).toEqual(LAVENDER);

    // tokens.css に値を持つテーマへ戻すと、当てた色が残らない。
    await pickThemeFromFooter(page, "light");
    expect(await colors(page)).toEqual(LIGHT);
    await expect(icon(page)).toHaveAttribute("href", "/favicon-light.svg");
    await pickThemeFromFooter(page, "teal");
    expect(await colors(page)).toEqual(TEAL);
    await expect(icon(page)).toHaveAttribute("href", "/favicon.svg");
  });

  test("前に「ライト」を選んでいた端末は、ライトのまま開く", async ({
    page,
  }) => {
    await page.addInitScript(
      (key) => localStorage.setItem(key, "light"),
      LEGACY_SCHEME_STORAGE_KEY
    );
    await page.goto("/explore", { waitUntil: "domcontentloaded" });
    expect(await colors(page)).toEqual(LIGHT);
    await page.locator("#site-footer-theme").click();
    await expect(themeTile(page, "light")).toBeChecked();
  });

  test("形の壊れた保存値は採らず、ティールで描く", async ({ page }) => {
    await page.addInitScript(
      (key) =>
        localStorage.setItem(
          key,
          '{"id":"custom","scheme":"light","tokens":{"bg":"red"}}'
        ),
      THEME_STORAGE_KEY
    );
    await page.goto("/explore", { waitUntil: "domcontentloaded" });
    expect(await colors(page)).toEqual(TEAL);
  });

  test("保存できない端末でも、選んだテーマが今のページに当たる", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("QuotaExceededError");
      };
    });
    await page.goto("/explore");
    await page.locator("#site-footer-theme").click();
    await pickTheme(page, "light");
    expect(await colors(page)).toEqual(LIGHT);
    await expect(themeTile(page, "light")).toBeChecked();
  });

  test("自分の色を決められ、読めない文字と主色は寄せて知らせる", async ({
    page,
  }) => {
    await page.goto("/explore");
    await page.locator("#site-footer-theme").click();
    const panel = themePanel(page);
    await expect(panel.getByLabel("背景", { exact: true })).toBeHidden();

    // はじめは、いまのテーマの色から始まる。
    await pickTheme(page, "custom");
    await expect(panel.getByLabel("背景の番号")).toHaveValue(
      themeColors(DEFAULT_THEME).bg
    );
    expect(await colors(page)).toEqual(TEAL);

    await panel.getByLabel("背景", { exact: true }).fill("#fff3d6");
    // 暗い地のための明るい文字は読めないので、黒い側へ寄せる。
    await expect(panel.locator(".theme-color-note").nth(1)).toContainText(
      "読めるように #"
    );
    await panel.getByLabel("文字の番号").fill("3a1f00");
    await panel.getByLabel("文字の番号").press("Enter");
    await expect(panel.locator(".theme-color-note").nth(1)).toBeHidden();
    await panel.getByLabel("主色の番号").fill("オレンジ");
    await panel.getByLabel("主色の番号").press("Tab");
    await expect(panel.getByLabel("主色の番号")).toHaveValue(
      themeColors(DEFAULT_THEME).accent
    );

    const mine = { page: "rgb(255, 243, 214)", text: "rgb(58, 31, 0)" };
    expect(await colors(page)).toEqual(mine);
    await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");

    // ほかのテーマに移っても、自分の色は残る。
    await pickTheme(page, "lime");
    expect(await colors(page)).not.toEqual(mine);
    await pickTheme(page, "custom");
    expect(await colors(page)).toEqual(mine);
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await colors(page)).toEqual(mine);
  });

  test("ほかのタブで変えると、開いているページも変わる", async ({
    page,
    context,
  }) => {
    await page.goto("/explore");
    const other = await context.newPage();
    await other.goto("/explore");
    await pickThemeFromFooter(other, "lavender");
    await expect.poll(() => colors(page)).toEqual(LAVENDER);
  });

  test("狭い画面でも、選ぶ画面が画面に収まる", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto("/explore");
    await page.locator("#site-footer-theme").click();
    await pickTheme(page, "custom");
    const box = (await themePanel(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(480);
    // 下にあふれた分は中で巻いて届く。
    await themePanel(page).getByLabel("主色の番号").click();
  });

  test("エディタでは設定・メニュー・インスペクタから開け、コードの配色も変わる", async ({
    page,
  }) => {
    await openEditor(page);
    // Monaco はテーマの土台 (vs / vs-dark) を外側の要素の class に出す。
    const monacoRoot = page.locator(".monaco-editor").first();
    const code = page.locator("#editor .view-line > span > span").first();
    await expect(monacoRoot).toHaveClass(/\bvs-dark\b/);
    const before = await code.evaluate((el) => getComputedStyle(el).color);

    await openSettings(page);
    const row = settingsDrawer(page).locator(
      '[data-setting-key="siteTheme"] button'
    );
    await expect(row).toHaveText(themeLabel("teal", "ja"));
    await row.click();
    await pickTheme(page, "rose");
    await expect(row).toHaveText(themeLabel("rose", "ja"));
    await expect(monacoRoot).not.toHaveClass(/\bvs-dark\b/);
    await expect
      .poll(() => code.evaluate((el) => getComputedStyle(el).color))
      .not.toBe(before);
    // Esc は選ぶ画面だけを閉じ、設定は開いたまま残る。
    await page.keyboard.press("Escape");
    await expect(themePanel(page)).toBeHidden();
    await expect(settingsDrawer(page)).toBeVisible();
    await settingsDrawer(page).locator(".settings-panel-close").click();

    await openAccountMenu(page);
    await page.locator("#bar-menu-theme").click();
    await expect(page.locator("#account-menu")).toBeHidden();
    await expect(themePanel(page)).toBeVisible();
    // 同じ明るさのテーマどうしでも、コードの文字の色が変わる。
    await pickTheme(page, "light");
    await page.keyboard.press("Escape");

    await openAccountMenu(page);
    await page.locator("#bar-menu-theme").click();
    await expect(themeTile(page, "light")).toBeChecked();
  });
});
