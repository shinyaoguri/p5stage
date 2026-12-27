/**
 * 作品ページの書く過程の早送り (#1511 / ADR 0156・1511)。
 *
 * 見せてよい静止画の範囲は単体テスト (`timelapse.test.ts`) が固定している。ここで見るのは、版の
 * バーの再生ボタンから静止画が流れて元の作品へ戻ること、作者が引っ込めた回が閲覧者の画面から消える
 * こと、閲覧者が押すまで何も取りに行かないこと。
 *
 * 静止画はエディタが 30 秒おきに送る (`process-stills.spec.ts`)。待たずに済むよう、同じ受け口へ
 * テストから送る。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import { wakeSketchCards } from "./helpers";
import { WEB_ORIGIN } from "./origins";
import { sketchWithSessions } from "./timelapse-sketch";

const play = (page: Page) => page.locator(".sketch-lapse-play");
const eye = (page: Page) => page.locator(".sketch-lapse-eye");
const slider = (page: Page) => page.locator(".sketch-lapse-range");
const picture = (page: Page) => page.locator(".sketch-lapse-screen img");

test("再生すると静止画が流れて作品へ戻り、作者が引っ込めた回は閲覧者から消える", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await sketchWithSessions(page, "E2E 早送り", [2, 2, 1]);
  const path = `${WEB_ORIGIN}/@${FAKE_VIEWER.login}/${id}`;

  const stranger = await browser.newContext({ locale: "ja-JP" });
  const viewer = await stranger.newPage();
  const asked: string[] = [];
  viewer.on("request", (request) => {
    if (/\/(sessions|stills)(\/|$)/.test(new URL(request.url()).pathname))
      asked.push(request.url());
  });
  await viewer.goto(path);
  await expect(play(viewer)).toBeVisible();
  // 版のバーには、最後を除く回の終わりに境目の印が付く。
  await expect(
    viewer.locator(".sketch-scrub-tick[data-session-end]")
  ).toHaveCount(2);
  expect(asked).toEqual([]);

  // 最初の 1 枚が届くまでは、作品を隠さない。
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await viewer.route("**/stills/**", async (route) => {
    await held;
    await route.continue();
  });
  await play(viewer).click();
  await expect(slider(viewer)).toBeVisible();
  await expect(viewer.locator(".sketch-lapse-screen")).toHaveCount(0);
  release();

  // 流れ出したら、キーボードで止め、つまみで行き来する。
  await expect(picture(viewer)).toBeVisible();
  await expect(eye(viewer)).toHaveCount(0);
  await expect(viewer.locator(".sketch-lapse-segment")).toHaveCount(3);
  await slider(viewer).focus();
  await viewer.keyboard.press("Home");
  await expect(slider(viewer)).toHaveValue("0");
  await expect(play(viewer)).toHaveAttribute("aria-label", "書く過程を再生");
  const first = await picture(viewer).getAttribute("src");
  await viewer.keyboard.press("End");
  await expect(slider(viewer)).toHaveValue("4");
  await expect(picture(viewer)).not.toHaveAttribute("src", first ?? "");
  await viewer.keyboard.press("Escape");
  await expect(picture(viewer)).toHaveCount(0);
  await expect(viewer.locator(".sketch-scrub-range")).toBeVisible();

  // 流し切ると、動いたままの作品に戻る。
  await play(viewer).click();
  await expect(picture(viewer)).toBeVisible();
  await expect(picture(viewer)).toHaveCount(0, { timeout: 15_000 });
  await expect(viewer.locator("#stage iframe")).toHaveCount(1);

  // 作者は、つまみを置いた回 (2 回目) を引っ込める。閉じると、版のバーからも外れて開き直される。
  await page.goto(path);
  await play(page).click();
  await slider(page).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(eye(page)).toHaveAttribute("aria-pressed", "false");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sketch-lapse-segment[data-hidden]")).toHaveCount(
    1
  );
  const reloaded = page.waitForEvent("load");
  await page.locator(".sketch-lapse-close").click();
  await reloaded;
  await expect(page.locator(".sketch-scrub-tick")).toHaveCount(3);

  await viewer.reload();
  await play(viewer).click();
  await expect(viewer.locator(".sketch-lapse-segment")).toHaveCount(2);

  // 作者の画面には残っていて、戻せる。
  await wakeSketchCards(page);
  await play(page).click();
  await slider(page).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(eye(page)).toHaveAttribute("aria-pressed", "true");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-pressed", "false");
  await viewer.reload();
  await play(viewer).click();
  await expect(viewer.locator(".sketch-lapse-segment")).toHaveCount(3);
  await stranger.close();
});
