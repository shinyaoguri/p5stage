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
  test(`更新の知らせ方の 3 案が 3 つの場面で並び、作品に重ならない (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/design#trial-update-notice");
    const trial = page.locator("#trial-update-notice");
    await expect(trial.locator(".design-trial-issue")).toHaveAttribute(
      "href",
      /\/issues\/834$/
    );
    const options = trial.locator(".design-trial-option");
    await expect(options).toHaveCount(3);
    // 知らせは入力のフォーカスを奪わない (#834)。
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
      "BODY"
    );
    for (const option of await options.all()) {
      const scenes = option.locator(".scene");
      await expect(scenes).toHaveCount(3);
      await expect(scenes.locator(".scene-name")).toHaveText([
        "エディタ",
        "作品ページ",
        "全画面の鑑賞中",
      ]);
      expect(
        await option.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(0);
      // 全画面の映像の上には札も帯も出さない。
      const fullscreen = option.locator('.scene[data-scene="fullscreen"]');
      await expect(
        fullscreen.locator(".update-tag, .update-strip, .scene-menu")
      ).toHaveCount(0);
      // 札と帯は作品の図形に重ならない (メニューは開いた間だけ重なる見本なので除く)。
      for (const scene of await scenes.all()) {
        const art = await scene.locator(".scene-art").boundingBox();
        for (const notice of await scene
          .locator(".update-tag, .update-strip")
          .all()) {
          const box = await notice.boundingBox();
          expect(art && box).toBeTruthy();
          const overlaps =
            box!.x < art!.x + art!.width &&
            art!.x < box!.x + box!.width &&
            box!.y < art!.y + art!.height &&
            art!.y < box!.y + box!.height;
          expect(overlaps).toBe(false);
        }
      }
    }
    // サービスの更新 (知らせの青) と作品の新しい保存版 (主色) を色で分ける。
    const work = await trial
      .locator(".work-update")
      .first()
      .evaluate((el) => getComputedStyle(el, "::after").backgroundColor);
    const service = await trial
      .locator(".update-tag-mark")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(service).not.toBe(work);
  });
}
