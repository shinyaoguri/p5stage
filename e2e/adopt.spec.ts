/**
 * 取り込みの導線 (Phase 2-6)。
 *
 * ここで見るのは**ログイン前でも踏める導線**に限る — ダイアログが開くか、入力の
 * 不備をその場で返すか。
 *
 * 取り込みが成立するところまでは `flow.spec.ts` が踏む (Phase 2-7)。切り離し
 * (「Gist を外す」) は ADR 0026 で廃止した。
 */

import { expect, test } from "@playwright/test";

import { openAdopt, openEditor } from "./helpers";

test.describe("Gist の取り込み", () => {
  test("ダイアログを開いて閉じられる", async ({ page }) => {
    await openEditor(page);

    await openAdopt(page);
    await expect(page.locator("#adopt-dialog")).toBeVisible();

    await page.locator("#adopt-dialog button", { hasText: "やめる" }).click();
    await expect(page.locator("#adopt-dialog")).toBeHidden();
  });

  test("空のまま取り込もうとするとその場で断る", async ({ page }) => {
    await openEditor(page);
    await openAdopt(page);

    await page.locator("#adopt-confirm").click();

    // サーバまで行かずに返す。閉じないので貼り直しからやり直さずに済む。
    await expect(page.locator("#adopt-error")).toHaveText(/URL または ID/);
    await expect(page.locator("#adopt-dialog")).toBeVisible();
  });

  test("ログインしていなければ取り込みはログインを促す", async ({ page }) => {
    await openEditor(page);
    await openAdopt(page);

    await page.locator("#adopt-ref").fill("0123456789abcdef0123456789abcdef");
    await page.locator("#adopt-confirm").click();

    await expect(page.locator("#adopt-error")).toHaveText(/ログイン/);
  });
});
