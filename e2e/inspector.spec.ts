import { expect, test } from "@playwright/test";
import { openEditor } from "./helpers";

test("インスペクタの開閉と投影をまたいで複数の展開状態を保つ", async ({
  page,
}) => {
  await openEditor(page);
  const dock = page.locator("#inspector");
  await expect(dock).toBeVisible({ timeout: 2500 });
  await page.locator("#project-details").click();
  await page.locator("#project-name").fill("Tidal Lines");
  await page.locator("#share-toggle").click();
  await expect(page.locator("#inspect-share")).toHaveJSProperty("open", true);
  await expect(page.locator("#inspect-work")).toHaveJSProperty("open", true);
  await expect(page.locator("#inspect-code")).toHaveJSProperty("open", true);
  await page.locator("#inspect-view summary").click();
  await page.locator("#inspect-close").click();
  await expect(dock).toBeHidden();
  await page.locator("#inspect-open").click();
  await page.locator("#project-screen").click();
  await expect(dock).toBeHidden();
  await expect(page.locator(".editor-bar")).toBeHidden();
  await expect(page.locator("#projection-credit")).toContainText("未保存");
  await expect(page.locator("#projection-title")).toHaveText("Tidal Lines");
  await page.keyboard.press("Escape");
  await expect(dock).toBeVisible();
  await expect(page.locator("#inspect-view")).toHaveJSProperty("open", false);
  await expect(page.locator("#inspect-work")).toHaveJSProperty("open", true);
});

test("表示の縮小図とコードの設定を実行中の作品と並べて使える", async ({
  page,
}) => {
  await openEditor(page);
  await expect(page.locator(".view-mini img")).toHaveCount(3);
  const size = page.locator('[data-param="fontSize"]');
  const before = await size.inputValue();
  await size.press("ArrowRight");
  const next = String(Number(before) + 1);
  await expect(page.locator("#inspect-code small")).toHaveText(next + " px");
  await expect(page.locator("#editor .view-lines").first()).toHaveCSS(
    "font-size",
    next + "px"
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const dock = await page.locator("#inspector").boundingBox();
  const stage = await page.locator("#stage").boundingBox();
  expect(dock!.y).toBeCloseTo(stage!.height, 0);
  await page.locator("#inspect-close").click();
  await expect(page.locator("#run")).toHaveAttribute("data-generation", "1");
  await page.reload();
  await expect(size).toHaveValue(next);
});
