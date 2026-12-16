/**
 * 作品ページのいいね (#201 / ADR 0033)。
 *
 * HTML に載るのは件数だけで、押せるボタンはログインしていて作者でない人にだけ JS が
 * 差し替える。「自分が押したか」は no-store の API から引くので、**再読み込みしても
 * 押した状態が残る**ことまで確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { login, openEditor, saveNewSketch } from "./helpers";

/** 種として置いてある他人の作品 (e2e/seed.sql)。ログインする偽利用者とは別人。 */
const FOREIGN_PATH = "/@e2e-author/E2EPublicSketch0";

/** セッションを引き終えるまで待つ (`SketchActions` の `data-ready` 属性)。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

function likeButton(page: Page) {
  return page.locator("#sketch-like-button");
}

/** ボタンの表記から件数を読む。 */
async function likeCount(page: Page): Promise<number> {
  const text = (await likeButton(page).textContent()) ?? "";
  const match = /いいね (\d+)/.exec(text);
  expect(match).not.toBeNull();
  return Number(match?.[1]);
}

test.describe("作品ページのいいね", () => {
  test("他人の作品に付けて、再読み込みしても残り、外せる", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(FOREIGN_PATH);
    await settled(page);

    const button = likeButton(page);
    await expect(button).toBeVisible();
    // 再試行で前の状態が残っていても始められるよう、外した状態に揃える。
    if ((await button.getAttribute("aria-pressed")) === "true") {
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "false");
    }
    const before = await likeCount(page);
    const heart = button.locator('svg[aria-hidden="true"]');
    await expect(heart).toHaveCSS("fill", "none");

    const put = page.waitForResponse(
      (response) =>
        response.url().endsWith("/like") &&
        response.request().method() === "PUT"
    );
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(heart).toHaveCSS(
      "fill",
      await button.evaluate((el) => getComputedStyle(el).color)
    );
    expect((await put).ok()).toBe(true);
    expect(await likeCount(page)).toBe(before + 1);

    await page.reload();
    await settled(page);
    await expect(likeButton(page)).toHaveAttribute("aria-pressed", "true");
    expect(await likeCount(page)).toBe(before + 1);

    await likeButton(page).click();
    await expect(likeButton(page)).toHaveAttribute("aria-pressed", "false");
    await expect(heart).toHaveCSS("fill", "none");
    expect(await likeCount(page)).toBe(before);
  });

  test("未ログインでは件数だけが出て、押せない", async ({ page }) => {
    await page.goto(FOREIGN_PATH);
    await settled(page);

    await expect(page.locator("#sketch-like")).toContainText("いいね");
    await expect(
      page.locator('#sketch-like svg[aria-hidden="true"]')
    ).toHaveCSS("fill", "none");
    await expect(likeButton(page)).toHaveCount(0);
  });

  test("自分の作品には押せない", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "自分の作品", "public");

    await page.goto(`/s/${id}`);
    await settled(page);

    await expect(page.locator("#sketch-like")).toContainText("いいね 0");
    await expect(likeButton(page)).toHaveCount(0);
  });

  test("API も自分の作品と未ログインを断る", async ({ page }) => {
    /** ページの中から叩く (同じオリジンからの要求として出どころの検査を通す)。 */
    const putLike = (sketchId: string) =>
      page.evaluate(async (target) => {
        const response = await fetch(`/api/sketches/${target}/like`, {
          method: "PUT",
        });
        return response.status;
      }, sketchId);

    await page.goto(FOREIGN_PATH);
    expect(await putLike("E2EPublicSketch0")).toBe(401);

    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "自分の作品 API", "public");
    expect(await putLike(id)).toBe(422);
  });
});
