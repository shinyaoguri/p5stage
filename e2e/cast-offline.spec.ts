/**
 * 通信断と本番の更新をまたぐ上演 (#835)。
 *
 * 続いていることは、出力窓に実際に出ている画素と、作品の文書に付けた印 (作り直されると消える) で見る。
 */

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import {
  createWork,
  openConsole,
  paint,
  relayCastApi,
  selectWork,
  shownColor,
  startInNewOutput,
} from "./cast-stage";
import { login } from "./helpers";
import { PREVIEW_PORT, WEB_ORIGIN } from "./origins";

const RED = "255,0,0";
const BLUE = "0,0,255";
const BLACK = "0,0,0";

/**
 * 2x1 の PNG。左が赤・右が青。
 *
 * 後ろに足すのは、種の `dot.png` と sha256 を分けるため。種の実体をログインする人が持つと、
 * 「所有していないアセットは配信に載らない」(`delivery-manifest.spec.ts`) が同じサーバで崩れる。
 */
const DOT_PNG = Buffer.concat([
  readFileSync(fileURLToPath(new URL("fixtures/dot.png", import.meta.url))),
  randomBytes(16),
]);

/** 赤で始まり、g を押すと初めて素材を読んで、その右半分の青で塗る。外部とも通信する。 */
const LATE_ASSET = `
const canvas = document.createElement("canvas");
[canvas.width, canvas.height] = [innerWidth, innerHeight];
canvas.style.display = "block";
document.body.append(canvas);
const context = canvas.getContext("2d");
context.imageSmoothingEnabled = false;
let dot = null;
const draw = () => {
  if (dot) context.drawImage(dot, 1, 0, 1, 1, 0, 0, canvas.width, canvas.height);
  else {
    context.fillStyle = "rgb(255,0,0)";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  requestAnimationFrame(draw);
};
draw();
addEventListener("keydown", (event) => {
  if (event.key !== "g") return;
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => { dot = image; };
  image.src = "dot.png";
});
fetch("https://api.example.test/").catch(() => {});
`;

const control = (page: Page, name: string) =>
  page.locator(`[data-control="${name}"]`);
const part = (page: Page, name: string) =>
  page.locator(`[data-part="${name}"]`);
const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(color);

/** 動いている作品の文書。 */
async function work(page: Page) {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if ((await frame.locator("canvas").count()) > 0) return frame;
  }
  throw new Error("作品が動いていません");
}

/** 素材を後から読む作品を映し、青一色の作品を次に選んでおく。 */
async function perform(page: Page, network: { down: boolean }) {
  await page.goto("/edit");
  await login(page);
  const sha256 = createHash("sha256").update(DOT_PNG).digest("hex");
  const uploaded = await page.evaluate(
    async ({ bytes, sha256 }) => {
      const body = new Uint8Array(bytes);
      const mime = "image/png";
      await fetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha256, size: body.length, mime }),
      });
      const response = await fetch(`/api/assets/${sha256}`, {
        method: "PUT",
        headers: { "Content-Type": mime },
        body,
      });
      return response.ok;
    },
    { bytes: [...DOT_PNG], sha256 }
  );
  expect(uploaded).toBe(true);
  const late = await createWork(page, "素材", "public", LATE_ASSET, {
    "assets.json": JSON.stringify({
      version: 1,
      assets: {
        "dot.png": { sha256, size: DOT_PNG.length, mime: "image/png" },
      },
    }),
  });
  const green = await createWork(page, "緑", "public", paint("rgb(0,255,0)"));

  await page.context().route("https://api.example.test/**", (route) =>
    route.fulfill({
      body: "ok",
      headers: { "Access-Control-Allow-Origin": "*" },
    })
  );
  await relayCastApi(page, () =>
    // 中継はブラウザの外を通るので、`setOffline` では切れない。
    network.down ? Promise.reject(new Error("offline")) : Promise.resolve()
  );
  await openConsole(page);
  await selectWork(page, late);
  const output = await startInNewOutput(page);
  await expectColor(output, RED);
  await selectWork(page, green);
  await expect(part(page, "selected-title")).toHaveText("緑");
  await (await work(page)).evaluate(() => document.body.classList.add("same"));
  return output;
}

const expectSameRun = async (page: Page) =>
  expect(
    await (
      await work(page)
    ).evaluate(() => document.body.classList.contains("same"))
  ).toBe(true);

test("通信が切れても、描画・暗転・初めて使う素材が続き、復旧で作り直さない", async ({
  page,
}) => {
  const network = { down: false };
  const output = await perform(page, network);

  await page.locator('[data-panel-toggle="check"]').click();
  await expect(part(page, "checks")).toContainText(
    "作品が api.example.test と通信しています"
  );
  await expect(part(page, "checks")).not.toContainText("揃えられません");

  network.down = true;
  await page.context().setOffline(true);
  await expect(part(page, "offline")).toContainText("通信が切れています");

  await output.keyboard.press("g");
  await expectColor(output, BLUE);
  await control(page, "blackout").click();
  await expectColor(output, BLACK);
  await control(page, "blackout").click();
  await expectColor(output, BLUE);

  // 次を確かめられないので、差し替えずに続ける。会場の窓には何も書かない。
  await page.locator('[data-panel-toggle="works"]').click();
  await control(page, "start").click();
  await expect(part(page, "refusal")).toContainText("今の映像を続けています");
  await expectColor(output, BLUE);
  expect(await output.evaluate(() => document.body.innerText.trim())).toBe("");

  network.down = false;
  await page.context().setOffline(false);
  await expect(part(page, "offline")).toBeHidden();
  await expectSameRun(page);
  await expectColor(output, BLUE);

  await control(page, "start").click();
  await expectColor(output, "0,255,0");
});

test("次を動かす所につながらなければ、今の映像を続ける", async ({ page }) => {
  const output = await perform(page, { down: false });
  const runner = (url: URL) =>
    url.port === String(PREVIEW_PORT) && url.pathname === "/runner/";
  await page.route(runner, (route) => route.abort());

  await control(page, "start").click();
  await expect(part(page, "state")).toContainText("確かめています");
  await expectColor(output, RED);
  await expect(part(page, "refusal")).toContainText(
    "作品を動かす場所につながりませんでした。今の映像を続けています",
    { timeout: 20_000 }
  );
  await expectColor(output, RED);
  await expectSameRun(page);

  await page.unroute(runner);
  await control(page, "start").click();
  await expectColor(output, "0,255,0");
  await expect(part(page, "refusal")).toBeHidden();
});

test("上演中に本番が更新されても、操作画面に知らせるだけで続ける", async ({
  page,
}) => {
  await page.clock.install();
  const output = await perform(page, { down: false });

  await page.route(`${WEB_ORIGIN}/api/revision`, (route) =>
    route.fulfill({
      json: { sha: "d".repeat(40) },
      headers: { "Access-Control-Allow-Origin": "*" },
    })
  );
  // 前のビルドのファイルは、もう配られない。
  await page
    .context()
    .route(/\/(_astro|assets)\//, (route) => route.fulfill({ status: 404 }));
  // 通常の間隔の後に 1 回、確かめる間隔の後にもう 1 回引く。
  for (const minutes of ["06:00", "03:00"]) {
    const asked = page.waitForResponse(`${WEB_ORIGIN}/api/revision`);
    await page.clock.fastForward(minutes);
    await asked;
  }
  await expect(part(page, "update")).toContainText("更新されました");

  await output.keyboard.press("g");
  await expectColor(output, BLUE);
  await control(page, "blackout").click();
  await expectColor(output, BLACK);
  expect(await output.evaluate(() => document.body.innerText.trim())).toBe("");
  await expectSameRun(page);
});
