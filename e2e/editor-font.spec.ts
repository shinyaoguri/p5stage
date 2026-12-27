/**
 * エディタの書体 (ADR 0048) の回帰テスト。
 *
 * 既定の書体は自分のオリジンから配る Web フォントで、Monaco はエディタを作った時点の
 * 書体で 1 文字の幅を測る。読み込みが後になると代わりの書体の幅が残り、**文字と
 * カーソルがずれる** (M PLUS 1 Code の半角は 0.5em で、代わりの等幅より狭い)。
 * 読み込み後に測り直していること (code-editor.ts) を、行末のカーソル位置で確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  openEditor,
  openInspector,
  readStoredSettings,
  replaceEditorContent,
} from "./helpers";

/** その書体のファイルが 1 つでも届いているか (書体は文字の範囲ごとに分かれている)。 */
function loadedFont(page: Page, name: string): Promise<boolean> {
  return page.evaluate(
    (wanted) =>
      [...document.fonts].some(
        ({ family, status }) =>
          family.replaceAll('"', "") === wanted && status === "loaded"
      ),
    name
  );
}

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

  test("一覧で選んだ書体だけを自分のオリジンから読み、リロードしても残る (#1377)", async ({
    page,
  }) => {
    const fonts: URL[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "font") fonts.push(new URL(request.url()));
    });
    const requested = (name: string) =>
      fonts.some((url) => url.pathname.includes(name));
    await openEditor(page);
    await page.evaluate(() => document.fonts.ready);
    // 既定のままなら、選べる書体の宣言も届いていない。
    const faces = () =>
      page.evaluate(() => [...document.fonts].map((face) => face.family));
    expect((await faces()).join()).not.toContain("JetBrains");

    await openInspector(page, "view");
    await page
      .locator("#inspect-font")
      .selectOption({ label: "JetBrains Mono" });
    const line = page.locator("#editor .view-line").first();
    // 持っていない文字 (日本語) は M PLUS 1 Code で出す。
    await expect(line).toHaveCSS(
      "font-family",
      /^"JetBrains Mono Variable", "M PLUS 1 Code Variable"/
    );
    await expect.poll(() => requested("jetbrains-mono")).toBe(true);
    expect(requested("fira-code")).toBe(false);
    expect([...new Set(fonts.map((url) => url.host))]).toEqual([
      new URL(page.url()).host,
    ]);

    // 書体が届いた後の幅で測り直し、行末のカーソルが文字の終わりに重なる。
    await replaceEditorContent(page, "// abcdefghijklmnopqrstuvwxyz0123456789");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const cursor = document.querySelector("#editor .cursor")!;
          const text = document.querySelector("#editor .view-line > span")!;
          return Math.abs(
            cursor.getBoundingClientRect().left -
              text.getBoundingClientRect().right
          );
        })
      )
      .toBeLessThan(2);

    await expect
      .poll(async () => JSON.stringify(await readStoredSettings(page)))
      .toContain("JetBrains Mono Variable");
    await page.reload();
    await expect(line).toHaveCSS("font-family", /^"JetBrains Mono Variable"/);
    await expect
      .poll(() => loadedFont(page, "JetBrains Mono Variable"))
      .toBe(true);
    await openInspector(page, "view");
    await expect(page.locator("#inspect-font option:checked")).toHaveText(
      "JetBrains Mono"
    );
  });

  test("一覧の書体は、どれも選べば届く (#1377)", async ({ page }) => {
    await openEditor(page);
    await openInspector(page, "view");
    const choice = page.locator("#inspect-font");
    const values = await choice
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value)
      );
    const listed = values.filter((value) => value !== "");
    expect(listed).toHaveLength(13);
    for (const value of listed) {
      await choice.selectOption(value);
      const face = /^"([^"]+)"/.exec(value)![1]!;
      await expect
        .poll(() => loadedFont(page, face), { message: face })
        .toBe(true);
    }
  });

  test("端末の書体は名前を打って選べ、打つまでは今の書体のまま (#1377)", async ({
    page,
  }) => {
    await openEditor(page);
    await openInspector(page, "view");
    const choice = page.locator("#inspect-font");
    const name = page.locator("#inspect-device-font");
    const line = page.locator("#editor .view-line").first();
    await expect(name).toBeHidden();
    await choice.selectOption({ label: "端末の書体…" });
    await expect(name).toBeFocused();
    await expect(line).toHaveCSS("font-family", /^"M PLUS 1 Code Variable"/);
    await name.fill("Courier New");
    await name.press("Enter");
    await expect(line).toHaveCSS("font-family", /^"?Courier New"?/);
    await choice.selectOption({ label: "M PLUS 1 Code" });
    await expect(name).toBeHidden();
    await expect(line).toHaveCSS("font-family", /^"M PLUS 1 Code Variable"/);
  });
});
