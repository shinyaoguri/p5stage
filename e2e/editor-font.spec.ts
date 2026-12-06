/**
 * エディタの書体 (ADR 0048) の回帰テスト。
 *
 * 既定の書体は自分のオリジンから配る Web フォントで、Monaco はエディタを作った時点の
 * 書体で 1 文字の幅を測る。読み込みが後になると代わりの書体の幅が残り、**文字と
 * カーソルがずれる** (M PLUS 1 Code の半角は 0.5em で、代わりの等幅より狭い)。
 * 読み込み後に測り直していること (code-editor.ts) を、行末のカーソル位置で確かめる。
 */

import { expect, test } from "@playwright/test";

import { openEditor } from "./helpers";

test.describe("エディタの書体", () => {
  test("既定は M PLUS 1 Code で、自分のオリジンから読む", async ({ page }) => {
    const fontHosts = new Set<string>();
    page.on("request", (request) => {
      if (request.resourceType() === "font") {
        fontHosts.add(new URL(request.url()).host);
      }
    });
    await openEditor(page);
    await page.evaluate(() => document.fonts.ready);

    await expect(page.locator(".view-line").first()).toHaveCSS(
      "font-family",
      /^"M PLUS 1 Code Variable"/
    );
    await expect(page.locator("body")).toHaveCSS(
      "font-family",
      /^"M PLUS U Variable"/
    );
    expect(
      await page.evaluate(() =>
        document.fonts.check('14px "M PLUS 1 Code Variable"')
      )
    ).toBe(true);
    expect([...fontHosts]).toEqual([new URL(page.url()).host]);
  });

  test("書体を読み終えた後、行末のカーソルは文字の終わりに重なる", async ({
    page,
  }) => {
    // 書体の到着をエディタの生成より後へ遅らせる (回線が遅い人の再現)。
    // 待たせないと手元ではフォントが先に届き、測り直しが無くても通ってしまう。
    await page.route("**/*.woff2", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.continue();
    });
    await openEditor(page);
    await page.evaluate(() => document.fonts.ready);

    await page.locator(".monaco-editor .view-lines").click();
    // 先頭に空行を作ってから打つ。既にある行の頭に打つと、カーソルの後ろに
    // 元の文字が残り、行末と比べられない。
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.type("// abcdefghijklmnopqrstuvwxyz0123456789");

    await expect
      .poll(() =>
        page.evaluate(() => {
          const cursor = document.querySelector(".monaco-editor .cursor");
          if (!(cursor instanceof HTMLElement)) return Number.NaN;
          // カーソルと同じ高さにある行 (DOM の並びは行の順と限らない)。
          const line = [
            ...document.querySelectorAll<HTMLElement>(
              ".monaco-editor .view-line"
            ),
          ].find((candidate) => candidate.style.top === cursor.style.top);
          const last = line?.querySelector("span > span:last-child");
          if (last == null) return Number.NaN;
          return Math.abs(
            cursor.getBoundingClientRect().left -
              last.getBoundingClientRect().right
          );
        })
      )
      .toBeLessThan(2);
  });
});
