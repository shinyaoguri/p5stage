/**
 * 作品ページとエディタの行き来 (ADR 0099 決定 7)。
 *
 * 両画面の帯の槽 (出口・名札・表示モード・作品について・全画面・右端のメニュー) と実行面・
 * コードに同じ `view-transition-name` を付け、移るときに作品と帯が留まって見えるように
 * する。名前は 1 ページに 1 つ (ADR 0095)。動きそのものは e2e ジョブの録画 (アニメーション
 * WebP) で確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { login, openEditor, saveNewSketch } from "./helpers";

/** 両画面に必ずある組の名前。 */
const SHARED = [
  "sketch-bar",
  "sketch-bar-exit",
  "sketch-bar-name",
  "sketch-bar-view",
  "sketch-bar-info",
  "sketch-bar-fullscreen",
  "sketch-bar-menu",
  "sketch-stage",
  "sketch-code",
] as const;

/** 描かれている要素の `view-transition-name` を数える (none は除く)。 */
async function transitionNames(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const counts: Record<string, number> = {};
    for (const element of document.querySelectorAll("*")) {
      // 描かれていない要素は写されない (出し入れする出口の片方など)。
      if (element.getClientRects().length === 0) continue;
      const name = getComputedStyle(element).viewTransitionName;
      if (name === "" || name === "none") continue;
      counts[name] = (counts[name] ?? 0) + 1;
    }
    return counts;
  });
}

/** 帯の右の群のボタンの位置 (左端と幅)。 */
async function rightSlots(page: Page) {
  const slots: Record<string, { x: number; width: number } | null> = {};
  for (const selector of [
    "#sketch-info-toggle",
    "#fullscreen",
    "#account-menu-toggle",
  ]) {
    const box = await page.locator(selector).boundingBox();
    slots[selector] = box === null ? null : { x: box.x, width: box.width };
  }
  return slots;
}

test.describe("作品ページとエディタの行き来", () => {
  test("両画面の帯の槽と実行面・コードは同じ名前を 1 つずつ持ち、右の群は同じ位置にある", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 行き来", "public");
    // 表示モードの部品は JS が組み立てる。揃うまで待つ。
    await expect(page.locator(".editor-bar .view-toggle")).toBeVisible();

    const editorNames = await transitionNames(page);
    for (const name of SHARED) expect(editorNames[name]).toBe(1);
    for (const [name, count] of Object.entries(editorNames)) {
      expect(count, `${name} が 1 ページに複数ある`).toBe(1);
    }
    const editorSlots = await rightSlots(page);

    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    await expect(page.locator(".sketch-bar .view-toggle")).toBeVisible();
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    const pageNames = await transitionNames(page);
    // 作品ページはコードを隠して開く (表示モードの既定)。コードの組だけは無くてよい。
    for (const name of SHARED.filter((name) => name !== "sketch-code")) {
      expect(pageNames[name]).toBe(1);
    }
    for (const [name, count] of Object.entries(pageNames)) {
      expect(count, `${name} が 1 ページに複数ある`).toBe(1);
    }

    // 右の群 (作品について・全画面・メニュー) は右端から同じ位置に並ぶ (ADR 0099 決定 1)。
    expect(await rightSlots(page)).toEqual(editorSlots);

    // 狭い画面 (2 段。余白とボタンを詰める境の下) でも同じ。
    await page.setViewportSize({ width: 375, height: 812 });
    const pageNarrow = await rightSlots(page);
    await page.locator("#sketch-edit-link").click();
    await expect(page.locator(".editor-bar .view-toggle")).toBeVisible();
    expect(await rightSlots(page)).toEqual(pageNarrow);
  });
});
