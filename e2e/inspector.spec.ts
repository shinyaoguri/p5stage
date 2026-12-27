import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  lastLineTop,
  login,
  openEditor,
  saveNewSketch,
  settledLastLineTop,
  replaceEditorContent,
  openInspector,
  switchVisibility,
  typeIntoEditor,
} from "./helpers";

async function expectPlainFrame(panel: Locator) {
  const frame = panel.locator(":scope > svg.frame");
  await expect(frame.locator(".frame-line")).toHaveCount(4);
  await expect(frame.locator(".frame-cross")).toHaveCount(0);
}

/** 見えているタブの中身が、送らずに収まっているか。 */
const overflow = (page: Page): Promise<number> =>
  page
    .locator(".inspect-panel:not([hidden])")
    .evaluate((panel) => panel.scrollHeight - panel.clientHeight);

test("パネルは 5 つのタブに分かれ、切り替えも開閉も作品の寸法と入力を変えない", async ({
  page,
}) => {
  await openEditor(page);
  const dock = page.locator("#inspector");
  const stage = page.locator("#stage");
  const title = page.locator("#project-details");
  await expect(dock).toBeVisible();
  await expect(dock.getByRole("tab")).toHaveText([
    "作品",
    "表示",
    "アセット",
    "資料",
    "解説",
  ]);
  await expect(title).toHaveRole("heading");
  await page.locator("#project-name").fill("Tidal Lines");
  await expect(title).toHaveText("Tidal Lines");
  const before = await stage.boundingBox();
  const save = await page.locator("#save-state").boundingBox();
  for (const [name, content] of [
    ["表示", "#view-mode-controls"],
    ["アセット", "#assets-panel-body"],
    ["資料", "#reference-query"],
    ["解説", "#readme-start"],
    ["作品", "#project-name"],
  ] as const) {
    await dock.getByRole("tab", { name }).click();
    await expect(dock.getByRole("tab", { name })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(dock.getByRole("tabpanel")).toHaveCount(1);
    await expect(dock.locator(content)).toBeVisible();
    await expectPlainFrame(dock);
    // 保存の状態と全画面は、どのタブでも同じ所にある。
    expect(await page.locator("#save-state").boundingBox()).toEqual(save);
    await expect(page.locator("#fullscreen")).toBeInViewport({ ratio: 1 });
    expect(await stage.boundingBox()).toEqual(before);
  }
  await expect(page.locator("#project-name")).toHaveValue("Tidal Lines");

  // 閉じて開いても、見ていたタブから続ける。
  await openInspector(page, "view");
  await page.locator("#inspect-close").click();
  await expect(dock).toBeHidden();
  await expect(page.locator("#inspect-status")).toHaveText("下書き");
  expect(await stage.boundingBox()).toEqual(before);
  await page.locator("#inspect-open").click();
  await expect(dock).toHaveAttribute("data-tab", "view");
  await expect(page.locator("#save-state")).toContainText("下書き");
});

test("1280×720 では、保存した作品でも「作品」と「表示」が送らずに収まる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditor(page);
  await login(page);
  await saveNewSketch(page, "潮目", "unlisted");
  for (const tab of ["work", "view"] as const) {
    await openInspector(page, tab);
    expect(await overflow(page), tab).toBeLessThanOrEqual(0);
  }
  await openInspector(page, "work");
  await expect(page.locator("#sketch-delete-button")).toBeInViewport({
    ratio: 1,
  });
  // 一覧に載らない理由を言う間も、下に余白を作らない (読み上げ用の説明が場所を取らない)。
  await switchVisibility(page, "public");
  await expect(page.locator("#share-visibility-note")).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  // 見出しは、「未保存」の間も 1 段に収まる。
  const head = page.locator(".inspector-head");
  const height = (await head.boundingBox())!.height;
  await typeIntoEditor(page, "// 書き換え");
  await expect(page.locator("#save-state")).toHaveAttribute(
    "data-save-status",
    "dirty"
  );
  expect((await head.boundingBox())!.height).toBe(height);
});

test("タブはキーボードだけで移れて、Esc で閉じるとコードの選択が残る", async ({
  page,
}) => {
  await openEditor(page);
  await replaceEditorContent(page, "// ABC");
  await page.keyboard.press("Shift+ArrowLeft");
  const input = await page.evaluateHandle(
    () => document.activeElement as HTMLElement
  );
  await page.locator("#inspect-tab-work").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#inspect-tab-readme")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#inspect-tab-view")).toBeFocused();
  await expect(page.locator("#inspect-view")).toBeVisible();
  // Tab は隣のタブではなく、その中身へ進む。
  await page.keyboard.press("Tab");
  await expect(page.locator("#view-overlay")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#inspector")).toBeHidden();
  await expect(page.locator("#inspect-open")).toBeFocused();
  await input.evaluate((el) => el.focus());
  await page.keyboard.press("z");
  await expect(page.locator("#editor .view-line").last()).toContainText("ABz");
});

test("コードはパネルの手前で折り返し、閉じると広がる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditor(page);
  const right = async (selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return box.x + box.width;
  };
  const panel = (await page.locator("#inspector").boundingBox())!.x;
  expect(await right("#editor .monaco-editor")).toBeLessThanOrEqual(panel);
  await page.locator("#inspect-close").click();
  await expect
    .poll(() => right("#editor .monaco-editor"))
    .toBeGreaterThan(panel);
});

test("表示は一行に収まり、狭い幅でも文字を調整できる", async ({ page }) => {
  await openEditor(page);
  await openInspector(page, "view");
  const size = page.locator('[data-param="fontSize"]');
  const before = await size.inputValue();
  await size.press("ArrowRight");
  const next = String(Number(before) + 1);
  await expect(page.locator("#inspect-view output").first()).toHaveText(next);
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
  // 読み直すと、最初のタブに戻る。
  await expect(page.locator("#inspector")).toHaveAttribute("data-tab", "work");
  await openInspector(page, "view");
  await expect(number).toHaveValue("18");
});

test.describe("タッチ画面のパネル", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 650 } });
  test("保存済みの作品で共有まで見え、画面の端まで横にあふれない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "潮目", "unlisted");
    const body = page.locator("#inspect-work");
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
  // 「作品」のタブに送りが要る高さで見る。
  await page.setViewportSize({ width: 1280, height: 300 });
  await openEditor(page);
  await page.locator("#project-name").fill("夜明け");
  await replaceEditorContent(page, "// 行\n".repeat(100) + "// ABC");
  await page.keyboard.press("Shift+ArrowLeft");
  const last = page.locator("#editor .view-line").last();
  await expect(last).toContainText("ABC");
  // 末尾へスクロール中の座標を開閉前の基準にしない。
  const y = await settledLastLineTop(page);
  const input = await page.evaluateHandle(
    () => document.activeElement as HTMLElement
  );
  const result = await page.evaluate(() => {
    const frame = document.querySelector("#stage iframe")!;
    const body = document.querySelector("#inspect-work")!;
    const snapshot = () => [
      frame === document.querySelector("#stage iframe"),
      frame.getBoundingClientRect().toJSON(),
      document.querySelector("#run")!.getAttribute("data-generation"),
      document.querySelectorAll("#inspector *").length,
    ];
    const before = snapshot();
    body.scrollTop = 20;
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
  await expect.poll(() => lastLineTop(page)).toBe(y);
  await page.keyboard.press("z");
  await expect(last).toContainText("ABz");
  await expect(last).not.toContainText("C");
});

test("見本帳でも、資料は本文を残し、タブを移っても入力と選択を保つ", async ({
  page,
}) => {
  await page.goto("/design#editor-tools-h");
  const desk = page.locator("#editor-tools-specimen");
  const code = desk.locator("textarea");
  const panel = desk.locator("#sample-tool");
  const settings = desk.locator("#sample-settings");
  const reading = desk.locator("#sample-reading");
  const actions = panel.locator("[data-tool-actions]");
  await code.fill("fill(200);");
  await code.press("Space");
  await expect(actions).toHaveCSS("opacity", "0.19");
  await expect(reading).toHaveCSS("opacity", "1");
  await expect(reading.locator("code:visible").first()).toHaveText(
    "fill(gray)"
  );
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-bar-quiet",
    /.*/
  );
  await code.press("Tab");
  await expect(desk.getByRole("tab", { name: "資料" })).toBeFocused();
  await expect(actions).toHaveCSS("opacity", "1");
  const switchTo = (name: string) => desk.getByRole("tab", { name }).click();
  await switchTo("設定");
  await expect(reading).toBeHidden();
  await expectPlainFrame(panel);
  await settings.locator("input").fill("月の影");
  await code.fill("circle(10,20,30);");
  await code.press("ArrowLeft");
  await expect(settings).toHaveCSS("opacity", "0.19");
  await expect(reading.locator('[data-function="fill"]')).not.toHaveAttribute(
    "hidden",
    /.*/
  );
  await switchTo("資料");
  await expect(settings).toBeHidden();
  await expect(reading.locator("code:visible").first()).toHaveText(
    "circle(x, y, d)"
  );
  await switchTo("設定");
  await expect(settings.locator("input")).toHaveValue("月の影");
  await settings.locator("input").press("Escape");
  const open = desk.getByRole("button", { name: "開く" });
  await expect(open).toBeFocused();
  await open.click();
  await switchTo("資料");
  for (const width of [320, 540, 541, 844]) {
    await page.setViewportSize({ width, height: 650 });
    expect(await desk.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0
    );
    const box = (await panel.boundingBox())!;
    const area = (await code.boundingBox())!;
    expect(box.y >= area.y + area.height).toBe(width <= 540);
  }
});

test("打鍵中はパネルが薄くなり、触れると戻る。資料の本文は薄めない", async ({
  page,
}) => {
  await openEditor(page);
  const work = page.locator("#inspect-work");
  await typeIntoEditor(page, "// 書いている");
  await expect(work).toHaveCSS("opacity", "0.19");
  await expect(page.locator(".inspector-tabs")).toHaveCSS("opacity", "0.19");
  await page.locator("#project-name").hover();
  await expect(work).toHaveCSS("opacity", "1");
  await openInspector(page, "reference");
  await typeIntoEditor(page, "// 読みながら書く");
  await expect(page.locator(".inspector-tabs")).toHaveCSS("opacity", "0.19");
  await expect(page.locator("#reference")).toHaveCSS("opacity", "1");
  await expect(page.locator("#reference-body")).toHaveCSS("opacity", "1");
});

test.describe("狭幅の道具", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 650 } });
  test("減光中も一度のタップで閉じられ、コードの最後の行はパネルの上まで送れる", async ({
    page,
  }) => {
    await openEditor(page);
    await replaceEditorContent(page, "// 行\n".repeat(60) + "// 最後");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#inspect-work")).toHaveCSS("opacity", "0.19");
    const last = page.locator("#editor .view-line").last();
    await expect(last).toContainText("最後");
    await expect
      .poll(async () => {
        const line = await last.boundingBox();
        const panel = await page.locator("#inspector").boundingBox();
        // Monaco は行の要素を作り直すので、測る瞬間に無いことがある (#1389)。
        if (line === null || panel === null) return false;
        return line.y + line.height <= panel.y;
      })
      .toBe(true);
    await page.locator("#inspect-close").tap();
    await expect(page.locator("#inspect-open")).toBeVisible();
  });
});
