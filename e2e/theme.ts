/**
 * E2E から見たサイトのテーマ (#1298 / ADR 1298)。
 *
 * `setTheme` は画面を通さずに当てる。選ぶ操作そのものは theme.spec.ts が見る。
 */

import { expect, type Locator, type Page } from "@playwright/test";

import {
  THEME_STORAGE_KEY,
  serializeTheme,
  type ThemeChoice,
} from "../apps/web/src/lib/theme";

/** テーマを、このあと開くページと、いま開いているページの両方に当てる。 */
export async function setTheme(
  page: Page,
  theme: "light" | "dark" | ThemeChoice
): Promise<void> {
  const choice: ThemeChoice =
    theme === "light"
      ? { id: "light", custom: null }
      : theme === "dark"
        ? { id: "teal", custom: null }
        : theme;
  const remember = ([key, value]: [string, string]) => {
    try {
      localStorage.setItem(key, value);
      // ほかのタブで選んだときと同じ道で、いまのページに当てる。
      window.dispatchEvent(new StorageEvent("storage", { key }));
    } catch {
      // まだ何も開いていないページと、実行 iframe には保存域が無い。
    }
  };
  const entry: [string, string] = [THEME_STORAGE_KEY, serializeTheme(choice)];
  await page.addInitScript(remember, entry);
  await page.evaluate(remember, entry);
}

/** テーマを選ぶ画面。 */
export const themePanel = (page: Page): Locator => page.locator("#theme-panel");

/** 開いている画面から、名前でテーマを選ぶ。 */
export const pickTheme = (page: Page, label: string): Promise<void> =>
  themePanel(page).getByRole("radio", { name: label, exact: true }).check();

/** フッターから開いて選び、閉じる。 */
export async function pickThemeFromFooter(
  page: Page,
  label: string
): Promise<void> {
  await page.locator("#site-footer-theme").click();
  await expect(themePanel(page)).toBeVisible();
  await pickTheme(page, label);
  await page.keyboard.press("Escape");
  await expect(themePanel(page)).toBeHidden();
}
