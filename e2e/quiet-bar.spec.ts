/**
 * 書いている間は上端の帯を透かす (#504 / ADR 0077 決定 2、#622 / ADR 0097 決定 2-3) の
 * 回帰テスト。
 *
 * 打鍵の判定そのもの (どの打鍵で沈むか) は単体テスト (apps/web/test/quiet-bar.test.ts) が
 * 見る。ここは実際のエディタに繋がっていること — Monaco が打鍵を受けても拾えていること、
 * 沈んだ帯の地が実際に透け、作品の上でポインタを動かしても透けたままで、帯に手を向けると
 * 戻ること — を見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor } from "./helpers";

/** 墨 (`--bg`)。暗い配色の既定。 */
const INK = "rgb(11, 11, 12)";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

async function expectQuiet(page: Page, quiet: boolean): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute(
    "data-bar-quiet",
    String(quiet)
  );
  // 地は消え、中身だけが薄く残る (帯ごと薄くすると墨の地も残る — ADR 0097 決定 2)。
  await expect(page.locator(".editor-bar")).toHaveCSS(
    "background-color",
    quiet ? TRANSPARENT : INK
  );
  await expect(page.locator(".editor-bar")).toHaveCSS("opacity", "1");
  await expect(page.locator(".editor-bar .chrome")).toHaveCSS(
    "opacity",
    quiet ? "0.19" : "1"
  );
}

/** エディタを押してから 1 文字打つ。 */
async function typeInEditor(page: Page): Promise<void> {
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press("x");
}

test.describe("書いている間の帯", () => {
  test.beforeEach(async ({ page }) => {
    await openEditor(page);
  });

  test("打つと地が透け、帯に乗せると戻る", async ({ page }) => {
    await expectQuiet(page, false);
    await typeInEditor(page);
    await expectQuiet(page, true);

    await page.mouse.move(200, 10);
    await expectQuiet(page, false);
  });

  test("帯の外 (作品・エディタの上) でポインタを動かしても透けたまま", async ({
    page,
  }) => {
    await typeInEditor(page);
    await expectQuiet(page, true);

    // 実行面はウィンドウ全体に敷かれているので、ここは作品の上 (ADR 0097 決定 1)。
    const viewport = page.viewportSize();
    if (viewport === null)
      throw new Error("ビューポートの大きさが分かりません");
    await page.mouse.move(viewport.width / 2, viewport.height / 2, {
      steps: 10,
    });
    await page.mouse.move(10, viewport.height - 10, { steps: 10 });
    // エディタを押し直しても (書き続ける手の動き) 戻らない。
    await page.locator("#editor .view-lines").click();
    await expectQuiet(page, true);
  });

  test("ショートカットでは沈まない", async ({ page }) => {
    await page.locator("#editor .view-lines").click();
    // 保存のショートカット。帯の保存の状態を見たい操作なので、帯は出たまま。
    await page.keyboard.press("ControlOrMeta+s");
    await expectQuiet(page, false);
  });

  test("キーボードで帯に入ると戻る", async ({ page }) => {
    await typeInEditor(page);
    await expectQuiet(page, true);

    await page.locator("#home-link").focus();
    await expectQuiet(page, false);
  });
});
