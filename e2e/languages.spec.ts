/**
 * 英語と日本語の URL (#1310 / ADR 0971)。
 *
 * 訳し終えるまで E2E の既定では閉じているので (`fixtures/release-context.ts`)、段階を開いた要求を
 * ヘッダーで送って確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";

const OFFERED = {
  "X-Test-Environment": "production",
  "X-Test-English": "production",
};
const SKETCH = "/@e2e-author/E2EPublicSketch0";

/** 言語の切り替えを除き、`/ja/` の外を指すサイトの画面へのリンク。 */
function strayLinks(page: Page): Promise<string[]> {
  return page
    .locator('a[href^="/"]:not([hreflang])')
    .evaluateAll((links) =>
      links
        .map((link) => link.getAttribute("href") ?? "")
        .filter((href) => !/^\/(?:ja(?:[/?#]|$)|api\/)/.test(href))
    );
}

test.describe("英語を既定にした環境", () => {
  test.use({ extraHTTPHeaders: OFFERED });

  test("同じ画面を英語と日本語で行き来でき、クエリとフラグメントが残る", async ({
    page,
  }) => {
    await page.goto("/explore?sort=live#here");
    const html = page.locator("html");
    const nav = page.locator("header .site-nav");
    await expect(html).toHaveAttribute("lang", "en");
    await expect(nav.getByRole("link", { name: "Sketches" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await page.getByRole("link", { name: "日本語" }).click();
    await expect(page).toHaveURL("/ja/explore?sort=live#here");
    await expect(html).toHaveAttribute("lang", "ja");
    await expect(nav.getByRole("link", { name: "作品" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await page.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL("/explore?sort=live#here");
  });

  test("日本語のページのリンクは、日本語のまま移る", async ({ page }) => {
    await page.goto("/ja/");
    expect(await strayLinks(page)).toEqual([]);

    await page.locator("header .site-nav").getByText("作品").click();
    await expect(page).toHaveURL("/ja/explore");

    // その場で開く検索は、候補も欄の送り先もブラウザで決まる。
    await page.keyboard.press("/");
    const search = page.locator("#site-search-dialog");
    await search.getByRole("combobox").fill("neon");
    await search.getByRole("option").first().waitFor();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/ja/search?q=neon");
  });

  test("転送先も同じ言語になる", async ({ request }) => {
    const get = (path: string) => request.get(path, { maxRedirects: 0 });
    const permalink = await get("/ja/s/E2EPublicSketch0");
    expect(permalink.status()).toBe(302);
    expect(permalink.headers().location).toBe(`/ja${SKETCH}`);
  });

  test("検索エンジンには、言語ごとの正規 URL と対を示す", async ({ page }) => {
    for (const [path, canonical] of [
      [SKETCH, SKETCH],
      [`/ja${SKETCH}`, `/ja${SKETCH}`],
    ] as const) {
      await page.goto(path);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        WEB_ORIGIN + canonical
      );
      for (const [hreflang, href] of [
        ["en", SKETCH],
        ["ja", `/ja${SKETCH}`],
        ["x-default", SKETCH],
      ] as const)
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${hreflang}"]`)
        ).toHaveAttribute("href", WEB_ORIGIN + href);
    }
  });

  test("/ja/ の下に、画面でないものと無いページは出さない", async ({
    request,
  }) => {
    for (const path of [
      "/ja/api/health",
      "/ja/a/x/y.png",
      "/ja/cast/",
      "/ja/robots.txt",
      "/ja/no-such-page",
    ])
      expect((await request.get(path)).status(), path).toBe(404);
  });

  test("無いページの案内も、開いた言語の中で移れる", async ({ page }) => {
    // 照合できないパスと、ページが断ったもの (並びの指定が違う) の両方。
    for (const path of ["/ja/no-such-page", "/ja/explore?sort=unknown"]) {
      expect((await page.goto(path))?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", "ja");
      expect(await strayLinks(page), path).toEqual([]);
    }
  });
});

test("提供していない環境では、何も付かない URL が日本語で /ja/ は無い", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({
    "X-Test-Environment": "production",
    "X-Test-English": "beta",
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator('link[rel="alternate"]')).toHaveCount(0);
  await expect(page.locator(".language-link")).toHaveCount(0);
  expect((await page.goto("/ja/"))?.status()).toBe(404);
});
