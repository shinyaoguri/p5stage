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

  // ダイアログの入力欄は、ページ側の入力欄と同じ共通の部品 (`.field` — #423)。
  // ダイアログだけに写した枠の定義が残っていると、枠の太さ・色・高さがずれる。
  test("入力欄はページ側の入力欄 (.field) と同じ枠と高さ", async ({ page }) => {
    await openEditor(page);
    await openAdopt(page);

    const input = page.locator("#adopt-ref");
    await expect(input).toHaveClass(/(^|\s)field(\s|$)/);
    const same = await input.evaluate((element) => {
      // 同じページにダイアログの外の `.field` を置いて見比べる。
      const probe = document.createElement("input");
      probe.className = "field";
      document.body.appendChild(probe);
      const a = getComputedStyle(element);
      const b = getComputedStyle(probe);
      const keys = [
        "border-top-width",
        "border-top-color",
        "border-top-left-radius",
        "min-height",
        "background-color",
      ];
      const diff = keys.filter(
        (key) => a.getPropertyValue(key) !== b.getPropertyValue(key)
      );
      probe.remove();
      return diff;
    });
    expect(same).toEqual([]);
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
