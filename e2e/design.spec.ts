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
  for (const colorScheme of ["dark", "light"] as const) {
    test(`ホバーの試行は選択とフォーカスを保ち、離れると戻る (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
      await page.goto("/design#trial-hover");
      const trial = page.locator("#trial-hover");
      const a = trial.locator('[data-option="A"]');
      const b = trial.locator('[data-option="B"]');
      await expect(b).toBeVisible();
      const primary = b.locator(".button-primary:enabled").first();
      const normal = b.locator(".button:not(.button-primary)").first();
      const accent = await primary.evaluate(
        (e) => getComputedStyle(e).backgroundColor
      );
      const ink = await normal.evaluate((e) => getComputedStyle(e).color);
      const corners = (target: typeof primary) =>
        target.evaluate((e) => {
          const style = getComputedStyle(e, "::after");
          return [style.content, style.animationDuration];
        });
      await primary.hover();
      await expect(primary).toHaveCSS("background-color", ink);
      await expect(primary).toHaveCSS("border-color", accent);
      expect(await corners(primary)).toEqual(['""', "0.12s"]);
      await normal.hover();
      await expect(normal).toHaveCSS("background-color", ink);
      await expect(primary).toHaveCSS("background-color", accent);
      expect((await corners(primary))[0]).toBe("none");

      for (const option of [a, b]) {
        const selected = option.locator('.chip[aria-pressed="true"]');
        await selected.hover();
        await expect(selected).toHaveCSS(
          "background-color",
          option === a ? accent : ink
        );
        await expect(selected).toHaveCSS("border-color", accent);
      }
      for (const selector of [
        ".toolbar-btn.is-active",
        ".file-tab.is-active",
        ".menu-item",
        ".card",
      ]) {
        const target = b.locator(selector).first();
        await target.hover();
        const surface =
          selector === ".card" ? target.locator(".card-caption") : target;
        await expect(surface).toHaveCSS("background-color", ink);
        // 四隅に縦横 1 本ずつ。線が欠けても疑似要素の有無だけでは気付けない。
        expect(
          await target.evaluate(
            (e) =>
              getComputedStyle(e, "::after").backgroundImage.match(
                /linear-gradient/g
              )?.length
          )
        ).toBe(8);
      }
      const disabled = b.locator(".button:disabled");
      await disabled.hover();
      expect((await corners(disabled))[0]).toBe("none");
      await expect(disabled).toHaveCSS("background-color", accent);
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await primary.hover();
      expect(await corners(primary)).toEqual(['""', "0s"]);
      await normal.focus();
      await page.keyboard.press("Tab");
      await expect(primary).toBeFocused();
      await expect(primary).toHaveCSS("outline-style", "solid");
      expect((await corners(primary))[0]).toBe("none");
      await page.setViewportSize({ width: 360, height: 760 });
      expect(await trial.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
        true
      );
    });
  }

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
