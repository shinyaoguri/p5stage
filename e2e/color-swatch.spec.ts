/**
 * 色の値の色見本とピッカー (Issue #193)。
 *
 * どこに出すか・数値を色と読んでよいか・どう書き戻すかの境界は
 * apps/web/test/color-swatch.test.ts が見る。ここでしか確かめられないのは、
 * **Monaco の中で実際に出て、ピッカーで選ぶと書き換わるか** — 登録の配線
 * (code-editor.ts)、Monaco の既定の色の検出と二重にならないこと、作品の他の
 * ファイルを見て `colorMode` を判定すること、開いただけでは書き換わらないこと。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  openEditor,
  openFile,
  readStoredDraft,
  typeIntoEditor,
} from "./helpers";

/** エディタの中の色見本 (Monaco が色の値の手前に差し込む小さな四角)。 */
const swatches = (page: Page) =>
  page.locator("#editor .colorpicker-color-decoration");

/** 色見本から開くピッカー。 */
const picker = (page: Page) => page.locator(".colorpicker-widget");

/**
 * `sketch.js` の今の中身。下書きの保存 (IndexedDB) から読む。画面の行
 * (`.view-lines`) は色見本の分の文字が混ざり、空白も詰められる。
 */
async function sketchSource(page: Page): Promise<string | null> {
  const draft = (await readStoredDraft(page)) as {
    files?: Record<string, string>;
  } | null;
  return draft?.files?.["sketch.js"] ?? null;
}

test.describe("色見本 (Issue #193)", () => {
  test("fill(255, 0, 0) に赤の色見本が出る", async ({ page }) => {
    await openEditor(page);
    await typeIntoEditor(page, "fill(255, 0, 0);");

    await expect(swatches(page)).toHaveCount(1);
    await expect(swatches(page)).toHaveCSS(
      "background-color",
      "rgb(255, 0, 0)"
    );
  });

  test("文字列の色の見本は 1 つだけ (Monaco の既定の検出と二重にならない)", async ({
    page,
  }) => {
    // Monaco は全言語に既定の色の検出を持つ。自前の供給元を登録した言語では
    // 止まるはずで (color-sources.ts)、止まらなければここで 2 つになる。
    await openEditor(page);
    await typeIntoEditor(page, "background('#141414');");

    // 出るまで待ってから数える (出る前の 0 個を「二重でない」と読まない)。
    await expect(swatches(page).first()).toHaveCSS(
      "background-color",
      "rgb(20, 20, 20)"
    );
    await expect(swatches(page)).toHaveCount(1);
  });

  test("colorMode を切り替えた作品では、数値に出さず文字列にだけ出す", async ({
    page,
  }) => {
    await openEditor(page);

    // 出る側を先に確かめる。ここが通らないと、下の「出ない」は何も言っていない。
    await typeIntoEditor(page, "fill(255, 0, 0); background('#0000ff');");
    await expect(swatches(page)).toHaveCount(2);

    // `colorMode` は別のファイルに書いても効く (グローバルに 1 つ)。
    await addFile(page, "palette.js");
    await typeIntoEditor(page, "function setupColors() { colorMode(HSB); }");
    // 見本は開くファイルを移ったときにも数え直される (Monaco がモデルの付け替えで
    // 訊きに来る)。
    await openFile(page, "sketch.js");

    await expect(swatches(page)).toHaveCount(1);
    await expect(swatches(page)).toHaveCSS(
      "background-color",
      "rgb(0, 0, 255)"
    );
  });

  test("ピッカーを開いただけでは書き換わらず、選ぶと元の書き方 (数値) で書き戻る", async ({
    page,
  }) => {
    await openEditor(page);
    await typeIntoEditor(page, "fill(20);");
    await expect.poll(() => sketchSource(page)).toBe("fill(20);");

    // 見本が打ち終えた中身で数え直されてから開く (打っている途中の見本を押すと、
    // Monaco は古い場所の色でピッカーを開く)。数え直す前は既定のテンプレートの見本が
    // 残っているので、まず 1 つになるのを待つ (2 つあると toHaveCSS は待たずに落ちる)。
    await expect(swatches(page)).toHaveCount(1);
    await expect(swatches(page)).toHaveCSS(
      "background-color",
      "rgb(20, 20, 20)"
    );
    await swatches(page).first().click();
    await expect(picker(page)).toBeVisible();
    // 見出しは書き戻す形。開いた時点では元の文字そのまま。
    await expect(picker(page).locator(".picked-color")).toHaveText("20");

    // 見出しを押すと今の色を書き戻すが、同じ色なので中身は変わらない。
    await picker(page).locator(".picked-color").click();
    await page.waitForTimeout(500);
    expect(await sketchSource(page)).toBe("fill(20);");

    // 彩度の箱で色を付けると、グレー 1 つの引数が RGB の 3 つに広がる。
    const box = await picker(page).locator(".saturation-wrap").boundingBox();
    if (box === null) throw new Error("ピッカーの彩度の箱が見えません");
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.3);

    await expect
      .poll(() => sketchSource(page))
      .toMatch(/^fill\(\d{1,3}, \d{1,3}, \d{1,3}\);$/);
    const [red, green, blue] = (
      ((await sketchSource(page)) ?? "").match(/\d+/g) ?? []
    ).map(Number);
    // 色相は赤のまま (グレーの色相は 0 = 赤)。
    expect(red).toBeGreaterThan(green ?? 255);
    expect(green).toBe(blue);
  });
});
