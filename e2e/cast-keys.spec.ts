/**
 * Cast のキーの分け方 (#873 の決定)。作品にフォーカスを渡さず、Cast のキー以外を作品へ届ける。
 *
 * 届いたことは、出力窓に実際に出ている色で見る。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  createWork,
  openConsole,
  relayCastApi,
  selectWork,
  shownColor,
  startInNewOutput,
} from "./cast-stage";
import { login } from "./helpers";
import { P5_CDN_URL } from "./p5";

const RED = "255,0,0";
const GREEN = "0,255,0";
const BLUE = "0,0,255";
const BLACK = "0,0,0";

/**
 * g を押している間は緑、t を打つと青、それ以外は赤の p5.js の作品。Cast のキーが届いたら白になる。
 * フォーカスを奪えるまで奪おうとする。
 */
const KEYS = `
let typed = false;
let leaked = false;
window.setup = () => createCanvas(windowWidth, windowHeight);
window.draw = () => {
  if (leaked) background(255);
  else if (keyIsDown("g")) background(0, 255, 0);
  else if (typed) background(0, 0, 255);
  else background(255, 0, 0);
};
window.keyTyped = () => { if (key === "t") typed = true; };
window.addEventListener("keydown", (event) => {
  if (["b", "B", " ", "Escape", "ArrowLeft"].includes(event.key)) leaked = true;
});
const steal = setInterval(() => {
  const canvas = document.querySelector("canvas");
  if (!canvas) return;
  canvas.tabIndex = 0;
  window.focus();
  canvas.focus();
  if (document.hasFocus()) clearInterval(steal);
}, 50);
const script = document.createElement("script");
script.src = "${P5_CDN_URL}";
document.head.append(script);
`;

const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(color);

test("作品のキーは届き、Cast のキーは作品がフォーカスを奪っても効く", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "キー", "public", KEYS);
  await relayCastApi(page);
  await openConsole(page);
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await expectColor(output, RED);

  // 入力欄で打つ文字は届かない。
  await page.locator("#cast-work").press("t");
  await page.locator('[data-control="close-surface"]').click();

  // 操作画面と出力窓のどちらで押しても届き、離すと戻る。
  for (const window of [page, output]) {
    await window.bringToFront();
    await window.keyboard.down("g");
    await expectColor(output, GREEN);
    await window.keyboard.up("g");
    await expectColor(output, RED);
  }

  await page.bringToFront();
  // ブラウザは、操作を受けていない iframe がフォーカスを奪うのを断る。`evaluate` は操作を受けた扱いに
  // なるので、断られない場合を作れる。
  const stolen = page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        window.addEventListener("blur", () => resolve(), { once: true })
      )
  );
  for (const frame of page.frames()) await frame.evaluate(() => undefined);
  await stolen;
  await expect(page.locator("#cast-console")).toBeFocused();
  await page.keyboard.press("b");
  await expectColor(output, BLACK);
  await page.keyboard.press("b");
  await expectColor(output, RED);
  for (const key of ["Escape", "ArrowLeft", "Shift+B"])
    await page.keyboard.press(key);
  await page.keyboard.press("t");
  await expectColor(output, BLUE);
});
