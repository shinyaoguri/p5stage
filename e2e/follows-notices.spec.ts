/**
 * フォローと、ヘッダーのお知らせ (#1561 / ADR 1561)。
 *
 * フォローした人のライブがベルに届き、開いて行けることと、フォローの関係が本人にしか
 * 見えないことを通しで確かめる。何をいつ知らせるかの細かい線引きは
 * `apps/web/test/notices.test.ts` が確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  completeLogin,
  login,
  openEditor,
  saveNewSketch,
  startLive,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { FAKE_VIEWER } from "./fake-github/viewer";
import { freshLogin, memberContext } from "./studio-helpers";

const FOLLOWING_PATH = "/following";
const followButton = (page: Page) => page.locator("main [data-follow]");
const bell = (page: Page) => page.locator(".notice-bell");
const accountReady = (page: Page) =>
  expect(page.locator("#site-account[data-ready='true']")).toBeAttached();

test("フォローした人のライブがベルに届き、開いて行ける", async ({
  page: author,
  browser,
}) => {
  test.slow();
  await openEditor(author);
  await login(author);
  const title = `雨の輪郭 ${Date.now()}`;
  await typeIntoEditor(
    author,
    "function setup(){ createCanvas(80,80); background(90); noLoop(); }"
  );
  const id = await saveNewSketch(author, title, "public");
  await waitForSeal(author, id);

  const context = await memberContext(browser, freshLogin());
  try {
    const fan = await context.newPage();
    await openEditor(fan);
    await login(fan);

    // まだ誰もフォローしていない。
    await fan.goto(FOLLOWING_PATH);
    await expect(fan.locator("#following-empty")).toBeVisible();
    await bell(fan).click();
    await expect(fan.locator("#site-notices")).toHaveText(
      "お知らせはありません"
    );

    await fan.goto(`/@${FAKE_VIEWER.login}`);
    await followButton(fan).click();
    await expect(followButton(fan)).toHaveText("フォロー中");
    await startLive(author);

    // 覚えている一覧は 1 分で古くなる。待たずに、フォローし直したときと同じく捨てる。
    await expect(async () => {
      await fan.evaluate(() => sessionStorage.clear());
      await fan.goto("/");
      await expect(bell(fan)).toHaveAttribute("data-unread", "live", {
        timeout: 2_000,
      });
    }).toPass({ timeout: 30_000 });
    await expect(bell(fan)).toHaveAccessibleName("お知らせ (新着あり)");

    const seen = fan.waitForResponse("**/api/notices/seen");
    await bell(fan).click();
    // 並行するほかのテストのライブも、同じ作者の新しい方として出ることがある。
    const row = fan.locator("#site-notices .notice");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(FAKE_VIEWER.login);
    await expect(row).toContainText("ライブ");
    await expect(row).toHaveAttribute("data-unread", "");
    expect((await seen).status()).toBe(204);
    await expect(bell(fan)).toHaveAttribute("data-unread", "none");

    // 見た後は、ページを移っても未読に戻らない。
    await row.click();
    await expect(fan).toHaveURL(new RegExp(`/@${FAKE_VIEWER.login}/`));
    await fan.evaluate(() => sessionStorage.clear());
    const reloaded = fan.waitForResponse("**/api/notices");
    await fan.goto("/");
    expect((await reloaded).ok()).toBe(true);
    await expect(bell(fan)).toHaveAttribute("data-unread", "none");

    // 「フォロー中」に並び、その場でやめられる。
    await fan
      .locator("header.site-header")
      .getByRole("button", { name: /アカウントのメニュー/ })
      .click();
    await fan
      .locator("#site-account-menu")
      .getByRole("link", { name: "フォロー中" })
      .click();
    await expect(fan).toHaveURL(FOLLOWING_PATH);
    await expect(fan.locator("main .person")).toHaveText([
      new RegExp(FAKE_VIEWER.login),
    ]);
    const stopped = fan.waitForResponse("**/api/follows/*");
    await followButton(fan).click();
    expect((await stopped).ok()).toBe(true);
    await expect(followButton(fan)).toHaveText("フォロー");
    await fan.reload();
    await expect(fan.locator("#following-empty")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("未ログインには一覧もベルも出さず、フォローはログインへ進む", async ({
  page,
}) => {
  const response = await page.goto(FOLLOWING_PATH);
  expect(response?.status()).toBe(401);
  expect(response?.headers()["cache-control"]).toContain("no-store");
  await expect(page.locator("#following-login-required")).toBeVisible();
  await accountReady(page);
  await expect(bell(page)).toHaveCount(0);

  await page.goto(`/@${FAKE_VIEWER.login}`);
  await followButton(page).click();
  await expect(
    page.getByRole("dialog").locator(".account-consent-proceed")
  ).toBeVisible();
});

test("自分のページにはフォローを出さず、狭い画面でもベルが 1 段目に収まる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/@${FAKE_VIEWER.login}`);
  await accountReady(page);
  await page
    .locator("#site-account")
    .getByRole("button", { name: "ログイン" })
    .click();
  await completeLogin(page, () =>
    page.locator("#login-consent .account-consent-proceed").click()
  );
  await expect(page.locator("main[data-own-tabs-ready]")).toBeAttached();
  await expect(followButton(page)).toBeHidden();

  const button = (await bell(page).boundingBox())!;
  const search = (await page.locator("a.site-search").boundingBox())!;
  expect(button.y).toBeLessThan(search.y + search.height);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(360);

  await bell(page).click();
  const panel = page.locator("#site-notices");
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeCloseTo(12, 0);
  expect(box.x + box.width).toBeCloseTo(348, 0);
});

test("まだ出していない環境では、入口も画面も無い", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "X-Test-Environment": "production" });
  expect((await page.goto(FOLLOWING_PATH))?.status()).toBe(404);
  await page.goto(`/@${FAKE_VIEWER.login}`);
  await expect(page.locator("main[data-own-tabs-ready]")).toBeAttached();
  await expect(followButton(page)).toHaveCount(0);
  await expect(page.locator("#site-account")).toHaveAttribute(
    "data-hide-notices",
    ""
  );
});
