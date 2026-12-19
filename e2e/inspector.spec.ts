import { expect, test, type Locator } from "@playwright/test";
import {
  login,
  openEditor,
  saveNewSketch,
  replaceEditorContent,
} from "./helpers";

async function expectPlainFrame(panel: Locator) {
  const frame = panel.locator(":scope > svg.frame");
  await expect(frame.locator(".frame-line")).toHaveCount(4);
  await expect(frame.locator(".frame-cross")).toHaveCount(0);
}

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
  await expectPlainFrame(dock);
  await page.locator("#inspect-side").click();
  expect((await dock.boundingBox())!.x).toBeLessThan(48);
  await expectPlainFrame(dock);
  expect(await stage.boundingBox()).toEqual(before);
  await page.locator("#inspect-side").click();
  const top = await page.locator("#save").boundingBox();
  const bottom = await page.locator("#fullscreen").boundingBox();
  await body.evaluate((e) => (e.scrollTop = e.scrollHeight));
  const offset = await body.evaluate((e) => e.scrollTop);
  expect(offset).toBeGreaterThan(0);
  expect(await page.locator("#save").boundingBox()).toEqual(top);
  expect(await page.locator("#fullscreen").boundingBox()).toEqual(bottom);
  await page.locator("#inspect-close").click();
  await expect(dock).toBeHidden();
  await expect(page.locator("#inspect-status")).toHaveText("未保存");
  await title.click();
  await expect(dock).toBeHidden();
  expect(await stage.boundingBox()).toEqual(before);
  await page.locator("#inspect-open").click();
  await expect.poll(() => body.evaluate((e) => e.scrollTop)).toEqual(offset);
  await expectPlainFrame(dock);
  await expect(
    page.locator("#project-screen, #exit-screen, #projection-credit")
  ).toHaveCount(0, { timeout: 2000 });
  await expect(page.getByRole("button", { name: /投影表示/ })).toHaveCount(0);
  await expect(page.locator("#save-revision")).toHaveText("未保存");
  await expect(title).toHaveText("Tidal Lines");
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
  await expectPlainFrame(box);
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
      await expect(page.locator("#fullscreen")).toBeInViewport({
        ratio: 1,
      });
    }
    await page.locator("#inspect-close").tap();
    await expect(page.locator("#inspector")).toBeHidden();
  });
});

test("メニュー中だけ道具を隠し、変換中の Escape とエディタの Escape を奪わない", async ({
  page,
}) => {
  await openEditor(page);
  const dock = page.locator("#inspector");
  const name = page.locator("#project-name");
  await name.fill("岸辺");
  await page.locator("#account-menu-toggle").click();
  await expect(page.locator("#account-menu")).toBeVisible();
  await expect(dock).toBeHidden({ timeout: 2000 });
  await page.keyboard.press("Escape");
  await expect(dock).toBeVisible();
  await expect(name).toHaveValue("岸辺");
  await name.focus();
  await name.dispatchEvent("keydown", {
    key: "Escape",
    isComposing: true,
    bubbles: true,
  });
  await expect(dock).toBeVisible();
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press("Escape");
  await expect(dock).toBeVisible();
  await name.press("Escape");
  await expect(page.locator("#inspect-open")).toBeFocused();
});

test("50 往復しても同じ実行面、世代、選択、入力値とスクロールを保つ", async ({
  page,
}) => {
  await openEditor(page);
  await page.locator("#project-name").fill("夜明け");
  await replaceEditorContent(page, "// 行\n".repeat(100) + "// ABC");
  await page.keyboard.press("Shift+ArrowLeft");
  const last = page.locator("#editor .view-line").last();
  await expect(last).toContainText("ABC");
  // 末尾へスクロール中の座標を開閉前の基準にしない。
  await page.evaluate(() => document.fonts.ready);
  let y = -1;
  await expect
    .poll(async () => {
      const previous = y;
      y = (await last.boundingBox())!.y;
      return previous === y;
    })
    .toBe(true);
  const input = await page.evaluateHandle(
    () => document.activeElement as HTMLElement
  );
  const result = await page.evaluate(() => {
    const frame = document.querySelector("#stage iframe")!;
    const body = document.querySelector(".inspector-sections")!;
    body.scrollTop = body.scrollHeight;
    const snapshot = () => [
      frame === document.querySelector("#stage iframe"),
      frame.getBoundingClientRect().toJSON(),
      document.querySelector("#run")!.getAttribute("data-generation"),
      document.querySelectorAll("#inspector *").length,
    ];
    const before = snapshot();
    const scroll = body.scrollTop;
    for (let i = 0; i < 50; i++) {
      for (const id of ["inspect-close", "inspect-open"]) {
        document.getElementById(id)!.click();
        if (JSON.stringify(snapshot()) !== JSON.stringify(before)) return false;
      }
      if (scroll !== body.scrollTop) return false;
    }
    return scroll > 0;
  });
  expect(result).toBe(true);
  await expect(page.locator("#project-name")).toHaveValue("夜明け");
  await expect(page.locator("#run")).toHaveAttribute("data-generation", "1");

  await expect(page.locator("#inspect-close")).toBeFocused();
  await input.evaluate((el) => el.focus());
  await expect.poll(async () => (await last.boundingBox())!.y).toBe(y);
  await page.keyboard.press("z");
  await expect(last).toContainText("ABz");
  await expect(last).not.toContainText("C");
});

test("資料は本文を残し、道具を切り替えても設定と選択を保つ", async ({
  page,
}) => {
  await page.goto("/design#editor-tools-h");
  const desk = page.locator("#editor-tools-specimen");
  const code = desk.locator("textarea");
  const settings = desk.locator("#sample-settings");
  const reading = desk.locator("#sample-reading");
  await code.fill("fill(200);");
  await code.press("Space");
  await expect(reading.locator("[data-tool-actions]")).toHaveCSS(
    "opacity",
    "0.19"
  );
  await expect(reading).toHaveCSS("opacity", "1");
  await expect(reading.locator("[data-body]")).toHaveCSS("opacity", "1");
  await expect(reading.locator("code:visible").first()).toHaveText(
    "fill(gray)"
  );
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-bar-quiet",
    /.*/
  );
  await code.press("Tab");
  await expect(reading.locator("button")).toBeFocused();
  await expect(reading.locator("[data-tool-actions]")).toHaveCSS(
    "opacity",
    "1"
  );
  const switchTo = (name: string) =>
    desk.getByRole("button", { name, exact: true }).click();
  await switchTo("設定");
  await expect(reading).toBeHidden();
  await expectPlainFrame(settings);
  await settings.locator("input").fill("月の影");
  await code.fill("circle(10,20,30);");
  await code.press("ArrowLeft");
  await expect(settings).toHaveCSS("opacity", "0.38");
  await expect(reading.locator('[data-function="fill"]')).not.toHaveAttribute(
    "hidden",
    /.*/
  );
  await switchTo("資料");
  await expect(settings).toBeHidden();
  await expectPlainFrame(reading);
  await expect(reading.locator("code:visible").first()).toHaveText(
    "circle(x, y, d)"
  );
  await switchTo("設定");
  await expect(settings.locator("input")).toHaveValue("月の影");
  await settings.locator("input").press("Escape");
  await expect(desk.getByRole("button", { name: "設定" })).toBeFocused();
  await switchTo("資料");
  for (const width of [320, 540, 541, 844]) {
    await page.setViewportSize({ width, height: 650 });
    expect(await desk.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0
    );
    const panel = (await reading.boundingBox())!;
    const area = (await code.boundingBox())!;
    expect(panel.y >= area.y + area.height).toBe(width <= 540);
  }
});

test.describe("狭幅の道具", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 650 } });
  test("減光中も一度のタップで設定を閉じられる", async ({ page }) => {
    await openEditor(page);
    await page
      .locator("#editor .view-lines")
      .tap({ position: { x: 10, y: 10 } });
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#inspector")).toHaveCSS("opacity", "0.38");
    await page.locator("#inspect-close").tap();
    await expect(page.locator("#inspect-open")).toBeVisible();
  });
});
