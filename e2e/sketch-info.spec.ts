/**
 * 作品の説明 (#85)。タグと同じ「作品の情報」ダイアログで書く。
 *
 * 確かめるのは 3 つ。**エディタで書いた説明が作品ページに出ること** (改行を残して)、
 * **開き直すと今の説明が入っていること**、**説明の語で検索に引っかかること**
 * (説明は FTS5 の索引の対象で、索引はトリガーで同期される — ADR 0020)。
 *
 * タグの側は tags.spec.ts が見る。
 */

import { expect, test } from "@playwright/test";

import { login, openEditor, openSketchInfo, saveNewSketch } from "./helpers";

test.describe("作品の説明", () => {
  test("保存するまでは書けず、理由が読める", async ({ page }) => {
    await openEditor(page);
    await login(page);

    await openSketchInfo(page);

    await expect(page.locator("#sketch-info-note")).toHaveText(
      /まだ保存されていません/
    );
    await expect(page.locator("#description-input")).toBeDisabled();
    await expect(page.locator("#sketch-info-confirm")).toBeDisabled();
  });

  test("書いた説明が改行ごと作品ページに出て、検索で引ける", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 説明を書く", "public");

    await openSketchInfo(page);
    // Enter は改行のまま (送らない)。説明は複数行を持てる。
    const description = page.locator("#description-input");
    await description.fill("");
    await description.pressSequentially("ゆらぐ格子の習作");
    await description.press("Enter");
    await description.pressSequentially("クリックで色が変わる");
    await expect(page.locator("#sketch-info-dialog")).toBeVisible();
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-dialog")).toBeHidden();

    await page.goto(`/s/${id}`);
    const shown = page.locator(".sketch-description");
    await expect(shown).toHaveText("ゆらぐ格子の習作\nクリックで色が変わる");
    // 改行は見た目でも残る (pre-wrap)。1 行に潰れていれば高さは 1 行分になる。
    await expect(shown).toHaveCSS("white-space", "pre-wrap");

    // 名前にもタグにも無い語。説明の索引から引けている。同じ名前の作品は
    // 繰り返し走らせると溜まるので、この作品の ID を指すリンクで見る。
    await page.goto("/search?q=" + encodeURIComponent("ゆらぐ格子"));
    await expect(
      page
        .getByRole("link", { name: "E2E 説明を書く" })
        .and(page.locator(`[href$="/${id}"]`))
    ).toBeVisible();
  });

  test("開き直すと今の説明が入っていて、空にすれば消える", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 説明を開き直す", "unlisted");

    await openSketchInfo(page);
    await page.locator("#description-input").fill("開き直しても残る説明");
    // ⌘/Ctrl+Enter で送れる (エディタの実行と同じ手つき)。
    await page.locator("#description-input").press("ControlOrMeta+Enter");
    await expect(page.locator("#sketch-info-dialog")).toBeHidden();

    // 作品を開き直す。説明は D1 から戻ってくる (`/files` の応答の `sketch`)。
    await page.goto(`/edit?sketch=${id}`);
    await openSketchInfo(page);
    await expect(page.locator("#description-input")).toBeEnabled();
    await expect(page.locator("#description-input")).toHaveValue(
      "開き直しても残る説明"
    );

    await page.locator("#description-input").fill("   ");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-dialog")).toBeHidden();

    await page.goto(`/s/${id}`);
    await expect(page.locator("h1")).toHaveText("E2E 説明を開き直す");
    await expect(page.locator(".sketch-description")).toHaveCount(0);
  });

  test("説明だけを書き替えてもタグは残る", async ({ page }) => {
    // 1 回の PATCH で両方を送るので、ダイアログに今のタグが入っていなければ
    // 説明を書いただけでタグが消える。
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 説明とタグ", "unlisted");

    await openSketchInfo(page);
    await page.locator("#tags-input").fill("e2e-info-keep");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-dialog")).toBeHidden();

    await openSketchInfo(page);
    await expect(page.locator("#tags-input")).toHaveValue("e2e-info-keep");
    await page.locator("#description-input").fill("タグを残したまま");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-dialog")).toBeHidden();

    await page.goto(`/s/${id}`);
    await expect(page.locator(".sketch-description")).toHaveText(
      "タグを残したまま"
    );
    await expect(page.locator(".sketch-tags a")).toHaveText(["e2e-info-keep"]);
  });
});
