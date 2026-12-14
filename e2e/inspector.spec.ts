import { expect, test } from "@playwright/test";
import { login, openEditor, saveNewSketch } from "./helpers";

test("一枚のインスペクタは作品の寸法を変えず、設定とスクロールを保持する", async ({
  page,
}) => {
  await openEditor(page);
  const dock = page.locator("#inspector");
  const body = dock.locator(".inspector-sections");
  const stage = page.locator("#stage");
  const title = page.locator("#project-details");
  await expect(dock).toBeVisible();
  await expect(dock.locator("details")).toHaveCount(0);
  await expect(title).toHaveRole("heading");
  await expect(dock.locator("#save")).toBeVisible();
  await expect(dock.locator("#share-menu")).toBeVisible();
  await expect(dock.locator("#assets-panel-body")).toBeVisible();
  await page.locator("#project-name").fill("Tidal Lines");
  await expect(title).toHaveText("Tidal Lines");
  const before = await stage.boundingBox();
  await expect(dock.locator(".frame-cross")).toHaveCount(4);
  await page.locator("#inspect-side").click();
  expect((await dock.boundingBox())!.x).toBeLessThan(48);
  expect(await stage.boundingBox()).toEqual(before);
  await page.locator("#inspect-side").click();
  const top = await page.locator("#save").boundingBox();
  const bottom = await page.locator("#project-screen").boundingBox();
  await body.evaluate((e) => (e.scrollTop = e.scrollHeight));
  const offset = await body.evaluate((e) => e.scrollTop);
  expect(offset).toBeGreaterThan(0);
  expect(await page.locator("#save").boundingBox()).toEqual(top);
  expect(await page.locator("#project-screen").boundingBox()).toEqual(bottom);
  await page.locator("#inspect-close").click();
  await expect(dock).toBeHidden();
  await expect(page.locator("#inspect-status")).toHaveText("未保存");
  await title.click();
  await expect(dock).toBeHidden();
  expect(await stage.boundingBox()).toEqual(before);
  await page.locator("#inspect-open").click();
  await expect.poll(() => body.evaluate((e) => e.scrollTop)).toEqual(offset);
  await page.locator("#project-screen").click();
  await expect(dock).toBeHidden();
  await expect(page.locator(".editor-bar")).toBeHidden();
  await expect(page.locator("#projection-credit")).toContainText("未保存");
  await expect(page.locator("#projection-title")).toHaveText("Tidal Lines");
  await page.keyboard.press("Escape");
  await expect(dock).toBeVisible();
  await expect(page.locator("#project-name")).toHaveValue("Tidal Lines");
  expect(await stage.boundingBox()).toEqual(before);
});

test("表示は一行に収まり、狭い幅でも文字を調整できる", async ({ page }) => {
  await openEditor(page);
  const size = page.locator('[data-param="fontSize"]');
  const before = await size.inputValue();
  await size.press("ArrowRight");
  const next = String(Number(before) + 1);
  await expect(page.locator("#inspect-code output").first()).toHaveText(next);
  await expect(page.locator("#editor .view-lines").first()).toHaveCSS(
    "font-size",
    next + "px"
  );
  await page.setViewportSize({ width: 320, height: 650 });
  const stage = page.locator("#stage");
  const frame = await stage.boundingBox();
  expect(frame?.width).toBe(320);
  expect(frame?.height).toBe(650);
  const box = page.locator("#inspector");
  expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  const number = page.locator('[data-number="fontSize"]');
  await expect(number).toHaveValue(next);
  await number.fill("99");
  await number.press("Tab");
  await expect(number).toHaveValue("48");
  await number.fill("18");
  await number.press("Tab");
  await expect(size).toHaveValue("18");
  await page.locator("#inspect-close").click();
  expect(await stage.boundingBox()).toEqual(frame);
  await expect(page.locator("#run")).toHaveAttribute("data-generation", "1");
  await page.reload();
  await expect(number).toHaveValue("18");
});

test.describe("タッチ画面のインスペクタ", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 650 } });
  test("保存済みの作品で共有まで見え、画面の端まで横にあふれない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "潮目", "unlisted");
    const body = page.locator(".inspector-sections");
    await body.evaluate((el) => (el.scrollTop = 0));
    await expect(page.locator("#share-copy-url")).toBeInViewport({ ratio: 1 });
    for (const width of [288, 320, 390]) {
      await page.setViewportSize({ width, height: 650 });
      expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0
      );
      await expect(page.locator("#project-screen")).toBeInViewport({
        ratio: 1,
      });
    }
    await page.locator("#inspect-close").tap();
    await expect(page.locator("#inspector")).toBeHidden();
  });
});
