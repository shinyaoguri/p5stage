/**
 * エディタ上のマウスの動きがスケッチへ届くことの回帰テスト (ADR 0028)。
 *
 * 透過エディタは実行面を覆っているので、何もしなければスケッチには `mousemove`
 * が 1 つも届かない。本体 → ランナー → スケッチと 2 段の iframe を跨いで
 * 合成したイベントを届ける経路なので、途中のどこが切れても単体テストでは
 * 分からない。座標の変換 (本体の viewport → ランナー → スケッチ) もここで押さえる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  consolePanel,
  expectGeneration,
  openEditor,
  openSettings,
  previewFrame,
  settingControl,
  typeIntoEditor,
} from "./helpers";

/** エディタの領域の上の一点 (本体の viewport 座標)。上に浮いている操作列やコンソールは避ける。 */
async function pointOverEditor(
  page: Page,
  fx: number,
  fy: number
): Promise<{ x: number; y: number }> {
  const box = await page.locator("#editor").boundingBox();
  if (box === null) throw new Error("エディタが表示されていません");
  return {
    x: Math.round(box.x + box.width * fx),
    y: Math.round(box.y + box.height * fy),
  };
}

/** その点がスケッチの文書の中でどこに当たるか。スケッチのフレームはランナー全面に敷かれている。 */
async function inSketch(
  page: Page,
  point: { x: number; y: number }
): Promise<{ x: number; y: number }> {
  const box = await previewFrame(page).boundingBox();
  if (box === null) throw new Error("実行 iframe が表示されていません");
  return { x: Math.round(point.x - box.x), y: Math.round(point.y - box.y) };
}

/** 書き換えて実行し、差し替わるまで待つ。 */
async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

test.describe("スケッチへの入力", () => {
  test("エディタの上で動かしたマウスが、スケッチの座標で pointermove と mousemove として届く", async ({
    page,
  }) => {
    await openEditor(page);
    // 合成したことはスケッチから見える (isTrusted)。届いた経路の確認に使う。
    await runSketch(
      page,
      'for (const type of ["pointermove", "mousemove"]) window.addEventListener(type, (e) => console.log(type + ":" + Math.round(e.clientX) + "," + Math.round(e.clientY) + ":" + e.isTrusted));'
    );

    const point = await pointOverEditor(page, 0.4, 0.5);
    await page.mouse.move(point.x - 10, point.y - 10);
    await page.mouse.move(point.x, point.y);

    const expected = await inSketch(page, point);
    await expect(consolePanel(page)).toContainText(
      `pointermove:${expected.x},${expected.y}:false`
    );
    await expect(consolePanel(page)).toContainText(
      `mousemove:${expected.x},${expected.y}:false`
    );
  });

  test("p5 の mouseX / mouseY と mouseMoved() に効く", async ({ page }) => {
    await openEditor(page);
    // 既定テンプレートの index.html (p5 1.x をグローバルモードで読む) のまま。
    await runSketch(
      page,
      'function setup() { createCanvas(windowWidth, windowHeight); } function mouseMoved() { console.log("p5:" + Math.round(mouseX) + "," + Math.round(mouseY)); }'
    );

    const point = await pointOverEditor(page, 0.5, 0.6);
    await page.mouse.move(point.x - 5, point.y);
    await page.mouse.move(point.x, point.y);

    const expected = await inSketch(page, point);
    await expect(consolePanel(page)).toContainText(
      `p5:${expected.x},${expected.y}`
    );
  });

  test("押す・離すは渡さない (コードを書く操作なので)", async ({ page }) => {
    await openEditor(page);
    await runSketch(
      page,
      'for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) window.addEventListener(type, () => console.log("pressed:" + type)); window.addEventListener("mousemove", () => console.log("moved"));'
    );

    const point = await pointOverEditor(page, 0.4, 0.5);
    await page.mouse.click(point.x, point.y);
    // 移動が届いた = クリックと同じ時点の入力まで経路を流れ切っている。
    // その後でクリックの痕跡が無いことを見る。
    await page.mouse.move(point.x + 20, point.y);
    await expect(consolePanel(page)).toContainText("moved");
    await expect(consolePanel(page)).not.toContainText("pressed:");
  });

  test("設定で切ると渡さない", async ({ page }) => {
    await openEditor(page);
    await runSketch(
      page,
      'window.addEventListener("mousemove", (e) => console.log("at:" + Math.round(e.clientX)));'
    );

    await openSettings(page);
    const toggle = await settingControl(page, "pointerToSketch");
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await page.keyboard.press("Escape");

    const off = await pointOverEditor(page, 0.3, 0.5);
    await page.mouse.move(off.x, off.y);

    await openSettings(page);
    await (await settingControl(page, "pointerToSketch")).check();
    await page.keyboard.press("Escape");

    const on = await pointOverEditor(page, 0.45, 0.5);
    await page.mouse.move(on.x, on.y);

    // 戻した後の位置は届き、切っていた間の位置は届いていない。
    await expect(consolePanel(page)).toContainText(
      `at:${(await inSketch(page, on)).x}`
    );
    await expect(consolePanel(page)).not.toContainText(
      `at:${(await inSketch(page, off)).x}`
    );
  });
});
