/** 検索欄が右のパネルに隠れず、どの幅でも押せること (#1295)。 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { editorModifier, openEditor, openInspector } from "./helpers";

const widget = (page: Page): Locator => page.locator(".find-widget");

/** 真ん中を押したときに、その要素 (か中身) へ届くか。 */
const reachable = (target: Locator): Promise<boolean> =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2
    );
    return element.contains(hit);
  });

async function openFind(page: Page): Promise<void> {
  // 狭い幅ではコードの欄の真ん中にパネルが重なるので、左上を押す。
  const modifier = await editorModifier(page);
  await page
    .locator("#editor .view-lines")
    .click({ position: { x: 60, y: 10 } });
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.type("let find1 = 1; let find2 = 2;");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(widget(page)).toHaveClass(/visible/);
  await page.keyboard.type("find");
}

for (const [label, size, tab] of [
  ["幅 1280px のパネル", { width: 1280, height: 720 }, null],
  ["幅 600px のパネル", { width: 600, height: 800 }, null],
  ["幅 1280px の資料", { width: 1280, height: 720 }, "reference"],
  ["幅 390px のパネル", { width: 390, height: 800 }, null],
] as const) {
  test(`${label}を開いたまま、検索欄の操作がすべて押せる`, async ({ page }) => {
    await page.setViewportSize(size);
    await openEditor(page);
    if (tab !== null) await openInspector(page, tab);
    const tool = page.locator(".editor-tool:not([hidden])");
    await expect(tool).toBeVisible();
    await openFind(page);

    const find = widget(page);
    for (const button of [
      ".find-part textarea",
      ".codicon-find-previous-match",
      ".codicon-find-next-match",
      ".codicon-widget-close",
    ]) {
      await expect
        .poll(() => reachable(find.locator(button)), { message: button })
        .toBe(true);
    }
    if (size.width >= 1280) {
      await expect(find.locator(".matchesCount")).toHaveText("1 / 2");
      expect(await reachable(find.locator(".matchesCount"))).toBe(true);
      await expect(find.locator(".find-part textarea")).toHaveAttribute(
        "placeholder",
        /^検索/
      );
    }

    // 置換の行も。押した後 (ポインタが乗ったまま) もアイコンが残る。
    const toggle = find.locator(".button.toggle");
    await toggle.click();
    expect(
      await toggle.evaluate((e) => getComputedStyle(e, "::before").content)
    ).not.toBe('""');
    for (const button of [
      ".replace-part textarea",
      ".codicon-find-replace",
      ".codicon-find-replace-all",
    ]) {
      await expect
        .poll(() => reachable(find.locator(button)), { message: button })
        .toBe(true);
    }

    // Esc は検索欄だけを閉じる。
    await page.keyboard.press("Escape");
    await expect(find).not.toHaveClass(/visible/);
    await expect(tool).toBeVisible();
  });
}

test("分割表示でコードの側を広げても、検索欄がパネルに隠れない", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 720 });
  await openEditor(page);
  await openInspector(page, "view");
  await page.locator("#view-split").click();
  await page.locator("#split-divider").focus();
  for (let i = 0; i < 20; i += 1) await page.keyboard.press("ArrowRight");
  await openFind(page);
  await expect
    .poll(() => reachable(widget(page).locator(".codicon-widget-close")))
    .toBe(true);
});
