/**
 * ページの左右の余白 (`--page-gutter`)。
 *
 * 値は `styles/tokens.css` にあり、どのレイアウトのページからも引ける。以前は `SiteLayout` に
 * だけ定義があり、`BaseLayout` で組む cast のページ (今は案内のページだけが本文を持つ) では未定義のまま使われて、余白の宣言が
 * まるごと効いていなかった (#956)。両方のレイアウトのページで、狭い幅と広い幅のそれぞれで
 * 余白が効いていることを確かめる。
 *
 * 未定義のまま使う書き方そのものは `npm run check:css-vars` が見る。
 */

import { expect, test } from "@playwright/test";

import { CAST_ORIGIN } from "./origins";

/** 幅ごとの余白。48rem 未満は 1rem、以上は帯の左右の余白 (`--bar-inset`) と同じ 32px。 */
const WIDTHS = [
  { width: 375, gutter: "16px" },
  { width: 1280, gutter: "32px" },
];

for (const { width, gutter } of WIDTHS) {
  test.describe(`幅 ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test(`cast の案内のページ (BaseLayout) は本文を端から ${gutter} 離す`, async ({
      page,
    }) => {
      // 操作画面は窓いっぱいに広がるので、公開段階で閉じたときの案内を見る。
      await page.setExtraHTTPHeaders({
        "X-Test-Environment": "production",
        "X-Test-Cast": "beta",
      });
      await page.goto(`${CAST_ORIGIN}/`);
      const main = page.locator(".cast-notice");
      await expect(main).toHaveCSS("padding-left", gutter);
      await expect(main).toHaveCSS("padding-right", gutter);
      // 未定義の変数は宣言ごと無効にするので、上下の余白も合わせて見る
      await expect(main).toHaveCSS("padding-top", "48px");
    });

    test(`404 のページ (SiteLayout) は本文を端から ${gutter} 離す`, async ({
      page,
    }) => {
      await page.goto("/no-such-page-e2e");
      const main = page.locator("main.not-found");
      await expect(main).toHaveCSS("padding-left", gutter);
      await expect(main).toHaveCSS("padding-right", gutter);
    });
  });
}
