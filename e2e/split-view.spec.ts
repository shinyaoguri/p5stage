/**
 * 分割表示 (#182 / ADR 0032) と、右上の表示モードの切り替え (#312) の回帰テスト。
 *
 * 配置は CSS だけで切り替えるので、単体テストでは「本当に並んだか」「スケッチが
 * ペインの寸法で動くか」が分からない。もう 1 つの肝はショートカットで、⌘/Ctrl + Shift + `\`
 * はスケッチをクリックした後 (フォーカスが 2 段の iframe の奥にあるとき) も
 * ランナーの中継で効かなければならない。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  consolePanel,
  expectGeneration,
  openEditor,
  openSettings,
  previewFrame,
  settingsDrawer,
  typeIntoEditor,
} from "./helpers";

/**
 * 幅・クリック・キャンバスの外の位置を console へ書くスケッチ。素の JS で 1 行に収める
 * (`typeIntoEditor` は改行を挟むブロックを崩す)。
 *
 * `e2e-outside` は、エディタ上のマウスの位置を中継したとき (ADR 0028) にだけ出る。
 * 分割表示ではエディタはスケッチの左にあるので、中継すると負の座標で届く。
 */
const PANE_LOGGER =
  'console.log("e2e-width:" + innerWidth); addEventListener("resize", () => console.log("e2e-width:" + innerWidth)); addEventListener("pointerdown", () => console.log("e2e-pressed")); addEventListener("pointermove", (e) => e.clientX < 0 && console.log("e2e-outside")); addEventListener("keydown", (e) => console.log("e2e-key:" + e.key));';

const SPLIT_SHORTCUT = "ControlOrMeta+Shift+Backslash";

async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

async function layout(page: Page): Promise<string | undefined> {
  return page.evaluate(() => document.documentElement.dataset.layout);
}

const MODE_BUTTONS = {
  edit: "#mode-edit",
  interact: "#mode-interact",
  split: "#mode-split",
} as const;

type Mode = keyof typeof MODE_BUTTONS;

/**
 * 表示モードの切り替えが今どれを示しているか。3 つのうちちょうど 1 つが押下表示で、
 * それが正本 (`html[data-layout]` / `html[data-interact]`) と揃っていること。
 */
async function expectMode(page: Page, mode: Mode): Promise<void> {
  for (const [name, selector] of Object.entries(MODE_BUTTONS)) {
    await expect(page.locator(selector)).toHaveAttribute(
      "aria-pressed",
      String(name === mode)
    );
  }
  await expect
    .poll(() => layout(page))
    .toBe(mode === "split" ? "split" : "overlay");
  await expect(page.locator("html")).toHaveAttribute(
    "data-interact",
    String(mode === "interact")
  );
}

/** 実行面の箱。並べた・積んだを位置で確かめる。 */
async function stageBox(
  page: Page
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await previewFrame(page).boundingBox();
  if (box === null) throw new Error("実行 iframe が表示されていません");
  return box;
}

/**
 * 実行面の中央をクリックし、スケッチに届くまで待つ。実行し直した直後は切り替えの
 * 演出の最中で、入ってくるスケッチは入力を受けない (interact.spec.ts と同じ理由)。
 */
async function clickSketchUntilPressed(page: Page): Promise<void> {
  const box = await stageBox(page);
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await expect(async () => {
    await page.mouse.click(x, y);
    await expect(consolePanel(page)).toContainText("e2e-pressed", {
      timeout: 500,
    });
  }).toPass();
}

test.describe("分割表示", () => {
  test("表示モードの「分割」で並べると、スケッチは右のペインに収まり、リロードしても残る", async ({
    page,
  }) => {
    await openEditor(page);
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error("viewport がありません");

    await page.locator("#mode-split").click();

    await expectMode(page, "split");
    // エディタ側が半分 (既定の比率)。スケッチは右半分から始まる。
    await expect
      .poll(async () => Math.round((await stageBox(page)).x))
      .toBe(viewport.width / 2);
    const editor = await page.locator("#editor").boundingBox();
    expect(editor).not.toBeNull();
    expect(editor!.x + editor!.width).toBeLessThanOrEqual(viewport.width / 2);
    await expect(page.locator("#split-divider")).toBeVisible();

    await page.reload();
    await expectGeneration(page, 1);
    await expectMode(page, "split");
    expect(Math.round((await stageBox(page)).x)).toBe(viewport.width / 2);
  });

  test("表示モードは 3 つを行き来でき、ショートカットで変えても切り替えの表示が追随する", async ({
    page,
  }) => {
    await openEditor(page);
    await expectMode(page, "edit");

    // 重ね・操作 → 分割 (操作モードを抜ける) → 重ね・操作 (分割から直接戻る)。
    await page.locator("#mode-interact").click();
    await expectMode(page, "interact");
    await page.locator("#mode-split").click();
    await expectMode(page, "split");
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
    await page.locator("#mode-interact").click();
    await expectMode(page, "interact");

    // 分割 → 重ね・編集 に戻ると、そのまま書ける。
    await page.locator("#mode-split").click();
    await expectMode(page, "split");
    await page.locator("#mode-edit").click();
    await expectMode(page, "edit");
    await page.keyboard.type("// e2e-back");
    await expect(page.locator("#editor")).toContainText("e2e-back");

    // ショートカットで変えても、切り替えの表示が正本と揃う。
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expectMode(page, "split");
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expectMode(page, "edit");
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expectMode(page, "interact");
  });

  test("配置は設定パネルに出さない (表示モードが持つ)", async ({ page }) => {
    await openEditor(page);
    await openSettings(page);
    const drawer = settingsDrawer(page);
    // パネル自体は組み上がっている (他の項目は並ぶ)。
    await expect(
      drawer.locator('[data-setting-key="editorTheme"]')
    ).toHaveCount(1);
    await expect(drawer.locator('[data-setting-key="layout"]')).toHaveCount(0);
  });

  test("スケッチはペインの寸法で動き、クリックは本物の入力として届く", async ({
    page,
  }) => {
    await openEditor(page);
    await runSketch(page, PANE_LOGGER);

    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect.poll(() => layout(page)).toBe("split");

    // windowWidth はペインの幅 (本体の window の幅ではない)。
    const width = Math.round((await stageBox(page)).width);
    await expect(consolePanel(page)).toContainText(`e2e-width:${width}`);

    // エディタの上をなぞっても、位置はスケッチへ渡らない (ADR 0028 の中継を止める)。
    const editor = await page.locator("#editor").boundingBox();
    expect(editor).not.toBeNull();
    await page.mouse.move(editor!.x + 20, editor!.y + 40);
    await page.mouse.move(editor!.x + 60, editor!.y + 80);

    // スケッチの上は、操作モードに入らなくてもクリックが届く。
    await clickSketchUntilPressed(page);
    await expect(consolePanel(page)).not.toContainText("e2e-outside");
  });

  test("⌘/Ctrl + Shift + \\ はエディタからもスケッチの中からも効く", async ({
    page,
  }) => {
    await openEditor(page);
    await runSketch(page, PANE_LOGGER);

    // エディタにフォーカスがあるとき (本体が Monaco より先に受け取る)。
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect.poll(() => layout(page)).toBe("split");

    // フォーカスはスケッチの文書へ移り、本体には keydown が届かない。ランナーが
    // 中継して戻す。ショートカットそのものはスケッチへは渡らない。
    await clickSketchUntilPressed(page);
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect.poll(() => layout(page)).toBe("overlay");
    await expect(consolePanel(page)).not.toContainText("e2e-key:|");
    await expect(page.locator("#split-divider")).toBeHidden();
  });

  test("並べている間は ⌘\\ で操作モードに入らない。入ったまま並べると抜ける", async ({
    page,
  }) => {
    await openEditor(page);

    await page.locator("#mode-interact").click();
    await expect(page.locator("html")).toHaveAttribute("data-interact", "true");

    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect.poll(() => layout(page)).toBe("split");
    await expect(page.locator("html")).toHaveAttribute(
      "data-interact",
      "false"
    );
    // エディタは薄いまま残らない (操作を受ける)。切り替えは分割の間も出ている。
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
    await expectMode(page, "split");

    // ⌘\ は何もしない。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(page.locator("html")).toHaveAttribute(
      "data-interact",
      "false"
    );
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
  });

  test("仕切りをドラッグすると比率が変わり、リロードしても残る", async ({
    page,
  }) => {
    await openEditor(page);
    const viewport = page.viewportSize();
    if (viewport === null) throw new Error("viewport がありません");
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect(page.locator("#split-divider")).toBeVisible();

    const divider = await page.locator("#split-divider").boundingBox();
    expect(divider).not.toBeNull();
    const startX = divider!.x + divider!.width / 2;
    const y = divider!.y + divider!.height / 2;
    const targetX = Math.round(viewport.width * 0.3);

    await page.mouse.move(startX, y);
    await page.mouse.down();
    // 実行面の上を跨いでも取られない (ドラッグの間は pointer-events を切る)。
    await page.mouse.move(viewport.width * 0.7, y, { steps: 5 });
    await page.mouse.move(targetX, y, { steps: 10 });
    await page.mouse.up();

    await expect
      .poll(async () => Math.round((await stageBox(page)).x))
      .toBe(targetX);
    await expect(page.locator("#split-divider")).toHaveAttribute(
      "aria-valuenow",
      "30"
    );

    await page.reload();
    await expectGeneration(page, 1);
    await expect
      .poll(async () => Math.round((await stageBox(page)).x))
      .toBe(targetX);
  });

  test("狭い画面では上にスケッチ・下にエディタを積む", async ({ page }) => {
    await page.setViewportSize({ width: 500, height: 800 });
    await openEditor(page);
    await page.keyboard.press(SPLIT_SHORTCUT);
    await expect.poll(() => layout(page)).toBe("split");

    const stage = await stageBox(page);
    expect(Math.round(stage.x)).toBe(0);
    expect(Math.round(stage.width)).toBe(500);

    const editor = await page.locator("#editor").boundingBox();
    expect(editor).not.toBeNull();
    // エディタはスケッチの下から始まる。
    expect(editor!.y).toBeGreaterThanOrEqual(stage.y + stage.height);
    await expect(page.locator("#split-divider")).toBeHidden();
  });
});
