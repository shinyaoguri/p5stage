/**
 * エディタに当てる本人の CSS とスクリプト (#491 / ADR 0073 決定 2)。
 *
 * 値の検証・保存・ファイルの形は custom.test.ts が持つ。ここで見るのは、実際のブラウザと CSP の上で
 * しか分からないこと:
 *
 * - CSS は打つとすぐ効き、読み込み直しても残る
 * - スクリプトは、警告を読んで有効にするまで動かない。CSP がそれを通すのは `/edit` だけ
 * - `/edit?safe` は、当てないだけでなく CSP の時点で動かせない
 * - 提供していない環境では、入口も CSP の例外も無い
 */

import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import {
  expectGeneration,
  openAccountMenu,
  openEditor,
  openInspector,
} from "./helpers";

const CSS = ".file-tab { letter-spacing: 7px; }";
/** 動いたことが外から見える印。`async` なのは、モジュールとして読まれていることも確かめるため。 */
const SCRIPT =
  "await null; document.documentElement.dataset.mine = String(Number(document.documentElement.dataset.mine ?? 0) + 1);";

const tab = (page: Page) => page.locator("#file-tabs .file-tab").first();
const mine = (page: Page) => page.locator("html[data-mine]");
const enabled = (page: Page) => page.locator("#custom-script-enabled");

async function openCustom(page: Page): Promise<void> {
  await openInspector(page, "view");
  await page.locator("#custom-open").click();
  await expect(page.locator("#custom-panel")).toHaveClass(/is-open/);
}

/** 今のタブの中身を入れ替える。補完や括弧の自動入力を挟まないよう、貼り付けと同じ入れ方にする。 */
async function write(page: Page, name: "css" | "script", text: string) {
  await page.locator(`#custom-tab-${name}`).click();
  await expect(page.locator("#custom-code .native-edit-context")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
}

async function stored(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown> | null>((resolve, reject) => {
        const request = indexedDB.open("p5stage");
        request.onerror = () => reject(new Error("開けない"));
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("settings")
            .objectStore("settings")
            .get("custom");
          get.onsuccess = () => {
            db.close();
            resolve((get.result as Record<string, unknown>) ?? null);
          };
        };
      })
  );
}

async function scriptSources(page: Page, path: string): Promise<string> {
  const response = await page.request.get(path);
  const header = response.headers()["content-security-policy"] ?? "";
  return /script-src ([^;]*)/.exec(header)?.[1] ?? "";
}

test.describe("自分の CSS とスクリプト", () => {
  test("CSS は打つとすぐ効き、読み込み直しても残る。セーフモードでは当てない", async ({
    page,
  }) => {
    await openEditor(page);
    await openCustom(page);
    await write(page, "css", CSS);
    await expect(tab(page)).toHaveCSS("letter-spacing", "7px");

    await expect.poll(async () => (await stored(page))?.css).toBe(CSS);
    await page.reload();
    await expectGeneration(page, 1);
    await expect(tab(page)).toHaveCSS("letter-spacing", "7px");

    // メニューからセーフモードへ。戻ると元どおり効く。
    await openAccountMenu(page);
    await page.locator("#safe-mode").click();
    await expect(page.locator("#safe-mode-banner")).toBeVisible();
    await expectGeneration(page, 1);
    await expect(tab(page)).toHaveCSS("letter-spacing", "normal");
    await page.locator("#safe-mode-exit").click();
    await expect(tab(page)).toHaveCSS("letter-spacing", "7px");
    await expect(page.locator("#safe-mode-banner")).toHaveCount(0);
  });

  test("スクリプトは警告を読んで有効にするまで動かず、止めると次から動かない", async ({
    page,
  }) => {
    await openEditor(page);
    await openCustom(page);
    await write(page, "script", SCRIPT);
    await expect.poll(async () => (await stored(page))?.script).toBe(SCRIPT);
    await page.reload();
    await expectGeneration(page, 1);
    await expect(mine(page)).toHaveCount(0);

    // やめると無効のまま。
    await openCustom(page);
    await page.locator("#custom-tab-script").click();
    await enabled(page).click();
    const dialog = page.locator(".confirm-dialog");
    await dialog.locator(".button").first().click();
    await expect(enabled(page)).not.toBeChecked();
    await expect(mine(page)).toHaveCount(0);

    // 有効にすると、その場で 1 度だけ動く。
    await enabled(page).click();
    await dialog.locator(".app-dialog-proceed").click();
    await expect(page.locator("html")).toHaveAttribute("data-mine", "1");
    await expect(enabled(page)).toBeChecked();
    await expect(page.locator("#custom-reload")).toBeHidden();

    // 直した分は、読み込み直してから効く。
    await write(page, "script", SCRIPT + "\n// 直した");
    await page.locator("#custom-reload").click();
    await expectGeneration(page, 1);
    await expect(page.locator("html")).toHaveAttribute("data-mine", "1");
    expect((await stored(page))?.script).toContain("直した");

    // 止める。2 度目からは確かめない。
    await openCustom(page);
    await page.locator("#custom-tab-script").click();
    await enabled(page).click();
    await page.locator("#custom-reload").click();
    await expectGeneration(page, 1);
    await expect(mine(page)).toHaveCount(0);
  });

  test("セーフモードでは、有効なスクリプトも動かず、CSP も通さない", async ({
    page,
  }) => {
    await openEditor(page);
    await openCustom(page);
    await write(page, "script", SCRIPT);
    await enabled(page).click();
    await page.locator(".confirm-dialog .app-dialog-proceed").click();
    await expect(mine(page)).toHaveCount(1);
    await expect
      .poll(async () => (await stored(page))?.scriptEnabled)
      .toBe(true);

    await page.goto("/edit?safe");
    await expectGeneration(page, 1);
    await expect(page.locator("#safe-mode-banner")).toBeVisible();
    await expect(mine(page)).toHaveCount(0);

    expect(await scriptSources(page, "/edit")).toContain("blob:");
    for (const path of ["/edit?safe", "/", "/explore", "/terms"])
      expect(await scriptSources(page, path), path).not.toContain("blob:");
  });

  test("書き出したファイルを別の端末で読み込むと、スクリプトは無効で入る", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await openCustom(page);
    await write(page, "css", CSS);
    await write(page, "script", SCRIPT);
    await enabled(page).click();
    await page.locator(".confirm-dialog .app-dialog-proceed").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#custom-export").click(),
    ]);
    expect(download.suggestedFilename()).toBe("p5stage-editor.json");
    const buffer = await readFile(await download.path());

    const context = await browser.newContext();
    const other = await context.newPage();
    await openEditor(other);
    await openCustom(other);
    const picker = other.locator("#custom-import-file");
    await picker.setInputFiles({
      name: "other.json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
    await expect(other.locator(".toast")).toContainText(
      "p5stage のエディタのファイルではありません"
    );
    await picker.setInputFiles({
      name: "p5stage-editor.json",
      mimeType: "application/json",
      buffer,
    });
    await other.locator(".confirm-dialog .app-dialog-proceed").click();
    await expect(tab(other)).toHaveCSS("letter-spacing", "7px");
    await other.locator("#custom-tab-script").click();
    await expect(enabled(other)).not.toBeChecked();
    await expect(mine(other)).toHaveCount(0);
    await expect.poll(async () => (await stored(other))?.script).toBe(SCRIPT);
    await context.close();
  });

  test("提供していない環境には、入口も CSP の例外も無い", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "X-Test-Environment": "production" });
    await openEditor(page);
    await openInspector(page, "view");
    await expect(page.locator("#more-settings")).toBeVisible();
    await expect(page.locator("#custom-open")).toHaveCount(0);
    await expect(page.locator("#custom-panel")).toHaveCount(0);
    const response = await page.request.get("/edit", {
      headers: { "X-Test-Environment": "production" },
    });
    expect(response.headers()["content-security-policy"]).not.toMatch(
      /script-src [^;]*blob:/
    );
  });
});
