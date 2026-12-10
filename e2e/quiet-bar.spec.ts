/**
 * 書いている間は上端の帯を沈める (#504 / ADR 0077 決定 2) の回帰テスト。
 *
 * 判定そのもの (どの打鍵で沈み、どのポインタの動きで戻るか) は単体テスト
 * (apps/web/test/quiet-bar.test.ts) が見る。ここは実際のエディタに繋がっていること —
 * Monaco が打鍵を受けても拾えていること、沈んだ帯が実際に薄くなり、手を帯へ向けると
 * 戻ること — を見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor } from "./helpers";

async function expectQuiet(page: Page, quiet: boolean): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute(
    "data-bar-quiet",
    String(quiet)
  );
  await expect(page.locator(".editor-bar")).toHaveCSS(
    "opacity",
    quiet ? "0.2" : "1"
  );
}

/** エディタを押してから 1 文字打つ (押した時点では戻っている)。 */
async function typeInEditor(page: Page): Promise<void> {
  await page.locator("#editor .view-lines").click();
  await expectQuiet(page, false);
  await page.keyboard.press("x");
}

test.describe("書いている間の帯", () => {
  test.beforeEach(async ({ page }) => {
    await openEditor(page);
  });

  test("打つと沈み、ポインタを動かすと戻る", async ({ page }) => {
    await expectQuiet(page, false);
    await typeInEditor(page);
    await expectQuiet(page, true);

    await page.mouse.move(200, 10);
    await expectQuiet(page, false);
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
