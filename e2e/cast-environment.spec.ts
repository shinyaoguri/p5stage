/**
 * Cast の環境チェックと、上演で固定する canvas の指定 (#1334 / ADR 0081 決定 7)。
 *
 * 固定が効いていることは、出力窓に実際に出ている画素と、作品の canvas の画素で見る。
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

/** `preserveDrawingBuffer: false` を指定して、赤で塗り続ける WebGL の作品。 */
const DISCARDING = `
const canvas = document.createElement("canvas");
[canvas.width, canvas.height] = [innerWidth, innerHeight];
canvas.style.display = "block";
document.body.append(canvas);
const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: false });
const draw = () => {
  gl.clearColor(1, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  requestAnimationFrame(draw);
};
draw();
`;

/** 画素密度を 2 にする、小さい p5.js の作品。 */
const DENSE = `
window.setup = () => {
  createCanvas(400, 300);
  pixelDensity(2);
};
window.draw = () => background(255, 0, 0);
const script = document.createElement("script");
script.src = "${P5_CDN_URL}";
document.head.append(script);
`;

async function perform(page: Page, code: string): Promise<Page> {
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "赤", "public", code);
  await relayCastApi(page);
  await openConsole(page);
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="output"]').click();
  await expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(RED);
  return output;
}

const workChecks = (page: Page) => page.locator('[data-part="checks"]');
const outputChecks = (page: Page) =>
  page.locator('[data-part="output-checks"]');

test("描画バッファを捨てる指定の WebGL の作品も、黒くならずに映る", async ({
  page,
}) => {
  await perform(page, DISCARDING);
  await expect(workChecks(page)).toContainText(
    "preserveDrawingBuffer: false は効きません"
  );
  // 仮想キャンバスと同じ大きさの作品では、大きさの知らせは出ない。
  await expect(outputChecks(page)).toContainText("fps");
  await expect(workChecks(page)).not.toContainText("収めて");
});

test("作品の画素は変わらず、大きさ・全画面・効かない指定を知らせる", async ({
  page,
}) => {
  const output = await perform(page, DENSE);
  await expect(workChecks(page)).toContainText(
    "作品 400×300 を、1920×1080 に収めて映しています"
  );
  await expect(workChecks(page)).toContainText("pixelDensity() は効きません");
  await expect(outputChecks(page)).toContainText("画面は 960×540 で");
  await expect(page.locator('[data-part="output-warnings"]')).toBeVisible();
  // 会場に映る窓には出さない。
  expect(await output.evaluate(() => document.body.innerText.trim())).toBe("");

  // 次の作品には、前の作品の知らせを残さない。
  await page.locator('[data-control="end"]').click();
  await expect(workChecks(page)).not.toContainText("pixelDensity()");
  await expect(outputChecks(page)).toBeEmpty();
});
