/**
 * 見つからないときのページ (pages/404.astro)。
 *
 * Astro は本文の無い 404 をこのページへ差し替える。道筋に当たらない URL だけでなく、
 * 各ページが自分で返す 404 (存在しないユーザー・作品) も同じ見た目になること、
 * そして**配信ホストでは差し替えない** (本体の画面を他者の中身のオリジンに載せない)
 * ことを確かめる。
 */

import { expect, test } from "@playwright/test";

import { ASSETS_ORIGIN } from "./origins";

const HEADING = "ページが見つかりませんでした";

test.describe("404 ページ", () => {
  test("道筋に無い URL ではサイトの 404 ページが出て、トップへ戻れる", async ({
    page,
  }) => {
    const response = await page.goto("/no-such-page-e2e");

    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: HEADING })).toBeVisible();
    await expect(page.locator(".site-header")).toBeVisible();

    await page.getByRole("link", { name: "トップへ戻る" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("ページが返す 404 も同じ見た目になり、キャッシュしない指示は残る", async ({
    page,
  }) => {
    const response = await page.goto("/@no-such-user-e2e");

    expect(response?.status()).toBe(404);
    expect(response?.headers()["cache-control"]).toContain("no-store");
    await expect(page.getByRole("heading", { name: HEADING })).toBeVisible();
  });

  // 道筋に当たらない URL (Astro が直接 404 ページを描く) と、道筋はあるが
  // ミドルウェアが配信ホストでは断る URL (本文の無い 404 の差し替え) の両方。
  for (const path of ["/no-such-page-e2e", "/edit"]) {
    test(`配信ホストでは本体の 404 ページを出さない (${path})`, async ({
      request,
    }) => {
      const response = await request.get(`${ASSETS_ORIGIN}${path}`);

      expect(response.status()).toBe(404);
      // 「無い」とだけ答える (middleware.ts)。本体の画面は載せない。
      expect(await response.text()).toBe("");
    });
  }
});
