/**
 * 本人の限定公開の作品 (#426)。
 *
 * 確かめるのは 2 つ。**本人には辿れる**こと (プロフィールに「限定公開」タブが出て、
 * 押すと自分の限定公開の作品が並ぶ)。**本人以外には何も示さない**こと (タブが出ず、
 * 一覧のページは 404 で、プロフィールの HTML に限定公開の作品の ID が含まれない)。
 *
 * 本人の側はログインする利用者 (`e2e-user`) が自分で限定公開の作品を保存して見る。
 * 他人の側は種の作者 (`e2e-author`) のページを使う (種に限定公開の作品がある — seed.sql)。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import { login, openEditor, saveNewSketch } from "./helpers";

/** 種の作者のページ。ログインする利用者とは別人。 */
const AUTHOR_PATH = "/@e2e-author";
const AUTHOR_UNLISTED_PATH = `${AUTHOR_PATH}/unlisted`;
/** 種の作者の限定公開の作品 (e2e/seed.sql)。 */
const AUTHOR_UNLISTED_ID = "E2EUnlistedSkt01";

const OWN_PATH = `/@${FAKE_VIEWER.login}`;
const OWN_UNLISTED_PATH = `${OWN_PATH}/unlisted`;

/** プロフィールの「限定公開」タブ。判定が済むまで待ってから返す。 */
async function unlistedTab(page: Page) {
  await expect(page.locator("main[data-own-tabs-ready='true']")).toBeAttached();
  return page
    .getByRole("navigation", { name: "プロフィールの表示" })
    .locator("[data-own-tab]");
}

test.describe("本人の限定公開の作品", () => {
  test("本人にはプロフィールにタブが出て、押すと自分の限定公開の作品が並ぶ", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const title = `E2E 本人の限定公開 ${Date.now()}`;
    const id = await saveNewSketch(page, title, "unlisted");

    await page.goto(OWN_PATH);
    const tab = await unlistedTab(page);
    await expect(tab).toBeVisible();
    // 共有キャッシュに載るページなので、タブに件数は載せない。
    await expect(tab).toHaveText("限定公開");
    // 公開の一覧には出ない (限定公開は混ぜない)。
    await expect(page.locator(`a[href$="/${id}"]`)).toHaveCount(0);

    await tab.click();
    await expect(page).toHaveURL(OWN_UNLISTED_PATH);
    await expect(page.locator(`a[href$="/${id}"]`).first()).toBeAttached();
    await expect(
      page.getByRole("heading", { name: "限定公開の作品", exact: true })
    ).toBeVisible();
  });

  test("本人のページは共有キャッシュに載らず、検索エンジンにも並ばない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const response = await page.goto(OWN_UNLISTED_PATH);
    expect(response?.status()).toBe(200);
    expect(response?.headers()["cache-control"]).toBe("private, no-store");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
  });

  test("未ログインには、タブも一覧のページも ID も示さない", async ({
    page,
  }) => {
    const profile = await page.goto(AUTHOR_PATH);
    expect(await profile?.text()).not.toContain(AUTHOR_UNLISTED_ID);
    await expect(await unlistedTab(page)).toBeHidden();

    const unlisted = await page.goto(AUTHOR_UNLISTED_PATH);
    expect(unlisted?.status()).toBe(404);
    expect(unlisted?.headers()["cache-control"]).toBe("no-store");
  });

  test("ログインしていても、他人の限定公開は見られない", async ({ page }) => {
    await openEditor(page);
    await login(page);

    await page.goto(AUTHOR_PATH);
    await expect(await unlistedTab(page)).toBeHidden();

    const unlisted = await page.goto(AUTHOR_UNLISTED_PATH);
    expect(unlisted?.status()).toBe(404);
  });
});
