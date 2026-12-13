/**
 * 見本帳 `/design` (#571)。トークンは tokens.css を読んで並べるので、色のトークンを足した・
 * 消したときに見本帳だけが古くならないこと、部品が本物のクラスで描かれることを見る。
 */

import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

const tokensCss = readFileSync(
  new URL("../apps/web/src/styles/tokens.css", import.meta.url),
  "utf8"
);

/** `:root {` の塊にある `#rrggbb` の色のトークンの名前。 */
function colorTokens(): string[] {
  const root = tokensCss.slice(
    tokensCss.indexOf(":root {"),
    tokensCss.indexOf("}", tokensCss.indexOf(":root {"))
  );
  return [...root.matchAll(/--([a-z-]+):\s*#[0-9a-f]{6}\s*;/gi)].map(
    ([, name]) => name!
  );
}

test.describe("見本帳", () => {
  test("tokens.css の色はすべて並び、見本は var() で塗られる", async ({
    page,
  }) => {
    const response = await page.goto("/design");
    expect(response?.status()).toBe(200);
    // 作る人のためのページなので検索に載せない。
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );

    const names = colorTokens();
    expect(names.length).toBeGreaterThanOrEqual(13);
    const swatches = page.locator("#colors .design-swatch");
    await expect(swatches).toHaveCount(names.length);
    for (const name of names) {
      await expect(
        page.locator(`#colors [data-token="${name}"] .design-token-name`)
      ).toHaveText(`--${name}`);
    }

    // 明暗を切り替えると見本の色も変わる (値を写していない)。
    const accent = page.locator(
      '#colors [data-token="accent"] .design-swatch-chip'
    );
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await accent.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    await page.emulateMedia({ colorScheme: "light" });
    await expect
      .poll(() =>
        accent.evaluate((element) => getComputedStyle(element).backgroundColor)
      )
      .not.toBe(dark);
  });

  test("部品は本物のクラスで描かれ、枠と十字は SVG で引かれる", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator("#components .button-primary")).toBeVisible();
    await expect(page.locator("#components .field")).toHaveCount(3);
    await expect(page.locator("#components .chip")).toHaveCount(3);
    await expect(page.locator("#components .drawer-head")).toHaveCSS(
      "height",
      "44px"
    );
    await expect(page.locator("#design-frame svg.frame")).toBeAttached();
  });

  test("試行の節は目次から辿れ、案は面ごとに 2 つ以上と面の Issue へのリンクを持つ (#603)", async ({
    page,
  }) => {
    await page.goto("/design");
    await expect(page.locator('.design-toc a[href="#trials"]')).toHaveText(
      "試行"
    );
    await expect(page.locator("#trials h2")).toHaveText("試行");

    // 案は components/design-trials/ に 1 面 1 ファイルで置き、選んだら消す (ADR 0114)。
    // 並べていない時期もあるので、無ければ空の表示、あれば面ごとの形を見る。
    const trials = page.locator("#trials .design-trial");
    const count = await trials.count();
    if (count === 0) {
      await expect(page.locator("#trials .design-trials-empty")).toBeVisible();
      return;
    }
    await expect(page.locator("#trials .design-trials-empty")).toHaveCount(0);
    for (const trial of await trials.all()) {
      await expect(trial).toHaveAttribute("id", /^trial-[a-z0-9-]+$/);
      expect(
        await trial.locator(".design-trial-option").count()
      ).toBeGreaterThanOrEqual(2);
      await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
        "href",
        /\/issues\/\d+$/
      );
    }
  });
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`p5stage の更新の札は知らせの青で、作品の新しい保存版の主色と分かれる (#854 / ${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/design#update-notice-h");
    const specimen = page.locator("#update-notice-specimen");
    const tag = specimen.locator(".update-tag");
    await expect(tag).toBeVisible();
    await expect(tag).toHaveText("更新");
    await expect(tag).toHaveAccessibleName(/p5stage が更新されました/);
    // 見本は照合に結ばない (ID を持たない — 本物の札だけが `#update-tag`)。
    await expect(page.locator("#update-tag")).toHaveCount(0);
    // 試行のファイルは消した (ADR 0114)。
    await expect(page.locator("#trial-update-notice")).toHaveCount(0);
    expect(
      await specimen.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);

    const color = (selector: string, pseudo?: string) =>
      page
        .locator(selector)
        .first()
        .evaluate(
          (el, p) => getComputedStyle(el, p ?? null).backgroundColor,
          pseudo
        );
    const info = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.background = "var(--info)";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    const accent = await color(
      '#colors [data-token="accent"] .design-swatch-chip'
    );
    expect(await color("#update-notice-specimen .update-tag-mark")).toBe(info);
    // 全画面の鑑賞中は「全画面を出る」に印だけ。色は札と同じ知らせの青。
    expect(
      await color("#update-notice-specimen .update-mark-specimen", "::after")
    ).toBe(info);
    expect(info).not.toBe(accent);
  });
}
