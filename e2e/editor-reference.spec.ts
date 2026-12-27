import { test, expect, type Page } from "@playwright/test";
import {
  openEditor,
  replaceEditorContent,
  openFile,
  addFile,
  lastLineTop,
  settledLastLineTop,
  openInspector,
  openSettings,
} from "./helpers";

async function show(page: Page) {
  await openInspector(page, "reference");
  await expect(page.locator("#reference-query")).toBeEnabled();
}

/** 名前で探し、先頭の結果を開く。 */
async function lookUp(page: Page, name: string) {
  await page.locator("#reference-query").fill(name);
  await page.locator("#reference-query").press("Enter");
  await expect(page.locator("#reference h2:visible")).toHaveText(name + "()");
}
const facts = (page: Page) => page.locator("#reference article");

test("分類から 2 回で説明に着き、来た道を戻れる (#1378)", async ({ page }) => {
  await openEditor(page);
  await show(page);
  const reference = page.locator("#reference");
  const back = page.locator("#reference-back");
  await expect(back).toBeHidden();
  await reference.getByRole("button", { name: /^図形/ }).click();
  await expect(reference.locator("h2:visible")).toHaveText("図形");
  await reference.getByRole("button", { name: "circle", exact: true }).click();
  await expect(reference.locator("h2:visible")).toHaveText("circle()");
  await expect(facts(page)).toContainText("Draws a circle.");
  await expect(page.locator("#reference-signatures")).toHaveText(
    "circle(x, y, d)"
  );
  await expect(page.locator("#reference-parameters dl > div")).toHaveText([
    /^xnumberx-coordinate/,
    /^ynumbery-coordinate/,
    /^dnumberdiameter/,
  ]);
  // 戻ると、押した項目に戻る。
  await expect(back).toHaveText(/図形/);
  await back.click();
  await expect(
    reference.getByRole("button", { name: "circle", exact: true })
  ).toBeFocused();
  await back.click();
  await expect(reference.getByRole("button", { name: /^図形/ })).toBeFocused();
  await expect(back).toBeHidden();
  // キーボードだけでも進める。
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(reference.locator("h2:visible")).toHaveText("色");
});

test("コード例は字下げされ、色がエディタの配色に従う (#1378)", async ({
  page,
}) => {
  await openEditor(page);
  await show(page);
  await lookUp(page, "lerp");
  const example = page.locator("#reference-description pre").first();
  await expect(example).toContainText("function setup() {\n  createCanvas(");
  await expect(example.locator("mark").first()).toHaveText("lerp");
  const keyword = example.locator('[data-token="keyword"]').first();
  await expect(keyword).toHaveText("function");
  const color = () => keyword.evaluate((el) => getComputedStyle(el).color);
  const before = await color();
  await openSettings(page);
  await page
    .locator('[data-setting-key="editorTheme"]')
    .selectOption("monokai");
  await expect.poll(color).not.toBe(before);
});

test("初回に資料だけを遅延取得し、検索・固定とコードの選択を保つ", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (/p5-reference|_virtual_p5-types/.test(r.url())) requests.push(r.url());
  });
  await openEditor(page);
  await replaceEditorContent(page, "// line\n".repeat(100) + "// ABC");
  await page.keyboard.press("Shift+ArrowLeft");
  const input = await page.evaluateHandle(
    () => document.activeElement as HTMLElement
  );
  const stage = page.locator("#stage iframe");
  const before = await stage.boundingBox();
  const last = page.locator("#editor .view-line").last();
  await expect(last).toContainText("ABC");
  const y = await settledLastLineTop(page);
  expect(requests.filter((r) => r.includes("p5-reference"))).toEqual([]);
  await show(page);
  const query = page.locator("#reference-query");
  const body = page.locator("#reference-description");
  await lookUp(page, "createCanvas");
  await expect(facts(page)).toContainText("Creates a canvas");
  await expect(
    body.locator('a[href="https://p5js.org/reference/p5/setup/"]').first()
  ).toBeVisible();
  await expect(page.locator("#reference-signatures code")).toHaveCount(3);
  await query.fill("nonsensezzz");
  await expect(page.locator("#reference-status")).toContainText("該当");
  await lookUp(page, "isMatrixArray");
  await expect(facts(page)).toContainText("説明がありません");
  await lookUp(page, "sin");
  await expect(facts(page)).toContainText("sine");
  await page.locator("#reference-pin").click();
  await page.locator("#inspect-close").click();
  await show(page);
  await expect(query).toHaveValue("sin");
  await expect(page.locator("#reference-pin")).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await input.evaluate((el) => el.focus());
  await expect.poll(() => lastLineTop(page)).toBe(y);
  await page.keyboard.press("z");
  await expect(last).toContainText("ABz");
  await expect(page.locator(".inspector-tabs")).toHaveCSS("opacity", "0.19");
  await expect(page.locator("#reference")).toHaveCSS("opacity", "1");
  expect(await stage.boundingBox()).toEqual(before);
  await expect(page.locator("#run")).toHaveAttribute("data-generation", "1");
  expect(requests.filter((r) => r.includes("/p5-reference.json"))).toHaveLength(
    1
  );
  expect(requests.filter((r) => r.includes("_virtual_p5-types"))).toHaveLength(
    1
  );
});

test("検索は Worker 無しでも使え、索引の読込を再試行できる", async ({
  page,
}) => {
  await page.route("**/ts.worker*.js", (route) => route.abort());
  await page.route("**/p5-reference.json*", (route) => route.abort(), {
    times: 1,
  });
  await openEditor(page);
  await openInspector(page, "reference");
  await page.locator("[data-tool-retry]").click();
  await lookUp(page, "sin");
  await expect(facts(page)).toContainText("sine");
});

test("既定版の呼び出しに追従し、同名の定義・固定・別の版では手動の資料を保つ", async ({
  page,
}) => {
  await openEditor(page);
  await show(page);
  const title = page.locator("#reference article h2");
  const pin = page.locator("#reference-pin");
  async function point(code: string) {
    await replaceEditorContent(page, code);
    await page.keyboard.press("ArrowLeft");
  }
  await point("sin(1)");
  await expect(title).toHaveText("sin()");
  await pin.click();
  await point("cos(1)");
  await page.waitForTimeout(400);
  await expect(title).toHaveText("sin()");
  await pin.click();
  await page.keyboard.press("Tab");
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await expect(title).toHaveText("cos()");
  await point("function sin(x){return x}; sin(1)");
  await page.waitForTimeout(450);
  await expect(title).toHaveText("cos()");
  await addFile(page, "local.js");
  await replaceEditorContent(page, "function sin(x){return x}");
  await openFile(page, "sketch.js");
  await point("sin(1)");
  await page.waitForTimeout(450);
  await expect(title).toHaveText("cos()");
  await openFile(page, "index.html");
  await replaceEditorContent(page, '<script src="p5@1.11.13.js"></script>');
  await openFile(page, "sketch.js");
  await point("circle(1,2,3)");
  await page.waitForTimeout(450);
  await expect(title).toHaveText("cos()");
  await lookUp(page, "circle");
  await expect(title).toHaveText("circle()");
  await expect(page.locator("#reference-status")).toContainText("手動");
});

test("型定義が届かなくても宣言が読め、説明だけを再試行できる", async ({
  page,
}) => {
  const types = "**/_virtual_p5-types*.js";
  await page.route(types, (route) => route.abort());
  await openEditor(page);
  await show(page);
  await lookUp(page, "createCanvas");
  await expect(page.locator("#reference-signatures code")).toHaveCount(3);
  await expect(page.locator("#reference-retry")).toBeVisible();
  await page.unroute(types);
  await page.locator("#reference-retry").click();
  await expect(facts(page)).toContainText("Creates a canvas", {
    timeout: 4000,
  });
});

test("幅390pxで入力中にエラーが流れても、固定した資料と設定を行き来できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openEditor(page);
  await page.locator("#project-name").fill("月の海");
  await page.locator("#inspect-close").click();
  await replaceEditorContent(
    page,
    'console.error("boom");console.log("next");'
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".console-summary-error")).toHaveText("boom");
  await show(page);
  await lookUp(page, "sin");
  await page.locator("#reference-pin").click();
  await page.locator("#account-menu-toggle").click();
  await expect(page.locator("#reference")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#reference article h2")).toHaveText("sin()");
  for (const height of [844, 440]) {
    await page.setViewportSize({ width: 390, height });
    const gaps = await page.evaluate(() => {
      const rect = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const panel = rect("#inspector");
      return [
        panel.top - rect("#editor").bottom,
        rect("#console").top - panel.bottom,
        // 見えている本文の高さ。低い画面では検索の欄ごと流す。
        Math.min(rect("#reference-body").bottom, rect("#reference").bottom) -
          Math.max(rect("#reference-body").top, rect("#reference").top) -
          30,
      ];
    });
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
  }
  await openInspector(page);
  await expect(page.locator("#project-name")).toHaveValue("月の海");
  await expect(page.locator("#run")).toHaveAttribute("data-generation", "2");
});

test("上下分割では出力と資料を開いたまま、設定・閉じる・固定を個別に押せる", async ({
  page,
}) => {
  await openEditor(page);
  await replaceEditorContent(
    page,
    'console.error("boom");console.log("next");'
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".console-line-message").last()).toHaveText("next");
  await openInspector(page, "view");
  await page.locator("#view-split").click();
  await show(page);
  await lookUp(page, "circle");
  await page.locator("#reference-pin").click();
  for (const width of [320, 390, 540, 541, 600]) {
    await page.setViewportSize({ width, height: width === 390 ? 370 : 740 });
    const blocked = await page.evaluate(() => {
      return [
        "inspect-close",
        "inspect-tab-work",
        "reference-pin",
        "reference-query",
      ].filter((id) => {
        const button = document.getElementById(id)!;
        const rect = button.getBoundingClientRect();
        return !button.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2
          )
        );
      });
    });
    expect(blocked, `${width}px`).toEqual([]);
  }
  await page.locator("#inspect-close").click();
  await expect(page.locator("#reference")).toBeHidden();
});
