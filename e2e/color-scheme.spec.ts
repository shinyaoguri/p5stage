/**
 * サイトの明暗 (#482 / ADR 0070)。
 *
 * 選べるのは「端末に従う / ライト / ダーク」で、既定は端末に従う。選んだ値は端末ごとに
 * 覚え、次に開いたときは描画の前に当てる (BaseLayout のインラインスクリプト)。
 * 色は `<html data-scheme>` とメディアクエリで `:root` のトークンを宣言し直すだけで切り替える
 * (`light-dark()` は本番ビルドの変換で入れ子が崩れた — #456 / #459)。E2E はビルドしたものを
 * 配るので、ここで本番と同じ CSS を見る。
 *
 * 値の正本は styles/tokens.css。暗: 地 #0b0b0c・文字 #f2f2ee、明: 地 #f6f6f1・文字 #0b0b0c。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  openAccountMenu,
  openEditor,
  openSettings,
  settingsDrawer,
} from "./helpers";

const DARK = { page: "rgb(11, 11, 12)", text: "rgb(242, 242, 238)" };
const LIGHT = { page: "rgb(246, 246, 241)", text: "rgb(11, 11, 12)" };

/** ページの地と本文の文字の色。 */
async function colors(page: Page) {
  return page.evaluate(() => ({
    page: getComputedStyle(document.body).backgroundColor,
    text: getComputedStyle(document.body).color,
  }));
}

/** フッターの明暗の 3 択 (#484)。 */
function schemeSwitch(page: Page) {
  return page.locator(".site-footer").getByRole("group", { name: "明暗" });
}

/** フッターの明暗の 3 択から選ぶ。 */
async function chooseFromFooter(page: Page, label: string): Promise<void> {
  await schemeSwitch(page).getByRole("button", { name: label }).click();
}

test.describe("明暗", () => {
  test("タブのアイコンはサイトの明暗を優先し、端末に従うときだけ端末の変化を追う", async ({
    page,
  }) => {
    const icon = page.locator('link[rel="icon"]');
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/explore");
    await expect(icon).toHaveAttribute("href", "/favicon-light.svg");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(icon).toHaveAttribute("href", "/favicon.svg");

    await chooseFromFooter(page, "ライト");
    await expect(icon).toHaveAttribute("href", "/favicon-light.svg");
    await page.reload();
    await expect(icon).toHaveAttribute("href", "/favicon-light.svg");

    await chooseFromFooter(page, "ダーク");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(icon).toHaveAttribute("href", "/favicon.svg");
    await chooseFromFooter(page, "端末に従う");
    await expect(icon).toHaveAttribute("href", "/favicon-light.svg");
  });

  test("選択を保存できなくてもタブはページの明暗に揃う", async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("QuotaExceededError");
      };
    });
    await page.goto("/explore");
    await chooseFromFooter(page, "ライト");
    expect(await colors(page)).toEqual(LIGHT);
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
      "href",
      "/favicon-light.svg"
    );
  });

  test("何も選んでいなければ端末の明暗に従う", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/explore");
    expect(await colors(page)).toEqual(LIGHT);
    await expect(page.locator("html")).not.toHaveAttribute("data-scheme");

    await page.emulateMedia({ colorScheme: "dark" });
    expect(await colors(page)).toEqual(DARK);
  });

  test("ライトを選ぶと端末が暗くても明になり、開き直しても保たれる", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/explore");
    expect(await colors(page)).toEqual(DARK);

    await chooseFromFooter(page, "ライト");
    expect(await colors(page)).toEqual(LIGHT);

    // 開き直したときは、モジュールのスクリプトより前 (描画の前) に属性が当たっている。
    // DOMContentLoaded の時点で見るので、後から差し替えて一瞬暗く見えることは無い。
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");
    expect(await colors(page)).toEqual(LIGHT);

    // 今の選択は 3 択の中で押されたままに見える。
    await expect(
      schemeSwitch(page).getByRole("button", { name: "ライト" })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      schemeSwitch(page).getByRole("button", { name: "端末に従う" })
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("ダークを選ぶと端末が明るくても暗になる", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/explore");
    expect(await colors(page)).toEqual(LIGHT);

    await chooseFromFooter(page, "ダーク");
    expect(await colors(page)).toEqual(DARK);
    await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
  });

  test("端末に従うに戻すと属性を外し、端末の明暗に戻る", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/explore");
    await chooseFromFooter(page, "ダーク");
    expect(await colors(page)).toEqual(DARK);

    await chooseFromFooter(page, "端末に従う");
    await expect(page.locator("html")).not.toHaveAttribute("data-scheme");
    expect(await colors(page)).toEqual(LIGHT);
  });

  test("壊れた保存値は採らず、端末に従う", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      localStorage.setItem("p5stage:color-scheme", "sepia");
    });
    await page.goto("/explore");
    await expect(page.locator("html")).not.toHaveAttribute("data-scheme");
    expect(await colors(page)).toEqual(LIGHT);
  });

  test("エディタの設定パネルで選ぶと、コードの札と構文色も明になる", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openEditor(page);
    // Monaco はテーマの土台 (vs / vs-dark) を外側の要素の class に出す。
    const monacoRoot = page.locator(".monaco-editor").first();
    await expect(monacoRoot).toHaveClass(/\bvs-dark\b/);

    // 明暗は設定パネルの「テーマ」群 (#507) と、右端のメニュー (作品ページと同じ部品 —
    // ADR 0099 決定 5) の両方にある。まず設定パネルで選ぶ。
    await openAccountMenu(page);
    await page.locator("#settings-toggle").click();
    const select = settingsDrawer(page).getByLabel("明暗");
    await expect(select).toHaveValue("system");
    await select.selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");
    // 既定テーマは紙の札の版 (transparent-light、土台は vs) に当て直す。
    await expect(monacoRoot).toHaveClass(/\bvs\b/);
    await expect(monacoRoot).not.toHaveClass(/\bvs-dark\b/);

    // 右端のメニューの 3 択も追いつく。メニューで選び直すと設定パネルの選択も追いつく。
    // 全高のドロワーは帯の右端 (メニューを開くボタン) に重なるので、先に閉じる。
    await settingsDrawer(page).locator(".settings-panel-close").click();
    await openAccountMenu(page);
    const menuScheme = page
      .locator("#account-menu")
      .getByRole("group", { name: "明暗" });
    await expect(
      menuScheme.getByRole("button", { name: "ライト" })
    ).toHaveAttribute("aria-pressed", "true");
    await menuScheme.getByRole("button", { name: "ダーク" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
    await expect(select).toHaveValue("dark");
    await expect(monacoRoot).toHaveClass(/\bvs-dark\b/);
    await menuScheme.getByRole("button", { name: "ライト" }).click();
    await expect(select).toHaveValue("light");

    // 開き直しても最初から明の版で描き、設定パネルの選択も覚えた値を指す。
    await openEditor(page);
    await expect(page.locator(".monaco-editor").first()).toHaveClass(/\bvs\b/);
    await openSettings(page);
    await expect(settingsDrawer(page).getByLabel("明暗")).toHaveValue("light");

    // サイトの側にも引き継がれる (同じ端末の同じ覚え)。
    await page.goto("/explore");
    expect(await colors(page)).toEqual(LIGHT);
  });

  test("端末に従っている間は、端末の明暗の変化でエディタのテーマも変わる", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openEditor(page);
    const monacoRoot = page.locator(".monaco-editor").first();
    await expect(monacoRoot).toHaveClass(/\bvs-dark\b/);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(monacoRoot).not.toHaveClass(/\bvs-dark\b/);
    await expect(monacoRoot).toHaveClass(/\bvs\b/);
  });
});
