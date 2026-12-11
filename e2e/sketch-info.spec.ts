/**
 * 作品の説明 (#85)。タグと同じ編集のドロワーで書く (ADR 0110 決定 3)。
 *
 * 確かめるのは 3 つ。**エディタで書いた説明が作品ページに出ること** (改行を残して)、
 * **開き直すと今の説明が入っていること**、**説明の語で検索に引っかかること**
 * (説明は FTS5 の索引の対象で、索引はトリガーで同期される — ADR 0020)。
 *
 * タグの側は tags.spec.ts が見る。
 */

import { expect, test } from "@playwright/test";

import {
  answerConfirm,
  infoPanel,
  login,
  openAssets,
  openEditor,
  openEditDrawer,
  openInfoPanel,
  projectName,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";

test.describe("作品の説明", () => {
  test("保存前は「情報」が先に保存するよう案内し、そこから保存できる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const panel = await openInfoPanel(page);
    await expect(panel.locator("#sketch-info-unsaved")).toContainText(
      "まだ保存していません"
    );
    // 書き先がまだ無いので、編集・履歴・Gist・削除は出さない。
    for (const selector of [
      "#sketch-info-edit",
      "#sketch-info-links",
      "#sketch-delete-button",
    ]) {
      await expect(panel.locator(selector), selector).toBeHidden();
    }
    // 保存すると何になるかは、保存する前に読める。
    await expect(panel.locator("[data-fact='license'] a")).toHaveText(
      "CC BY 4.0"
    );

    await panel.locator("#sketch-info-save").click();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/\?sketch=/);
    await openInfoPanel(page);
    await expect(panel.locator("#sketch-info-unsaved")).toBeHidden();
    await expect(panel.locator("#sketch-info-edit")).toBeVisible();
    await expect(panel.locator("#sketch-delete-button")).toBeVisible();
  });

  test("書いた説明が改行ごと作品ページに出て、検索で引ける", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    // 雛形のままでは一覧・検索に載らない (ADR 0084)。1 行でも書いてから保存する。
    await typeIntoEditor(page, "function setup() { createCanvas(100, 100); }");
    const id = await saveNewSketch(page, "E2E 説明を書く", "public");

    await openEditDrawer(page);
    // Enter は改行のまま (送らない)。説明は複数行を持てる。
    const description = page.locator("#description-input");
    await description.fill("");
    await description.pressSequentially("ゆらぐ格子の習作");
    await description.press("Enter");
    await description.pressSequentially("クリックで色が変わる");
    await expect(page.locator("#sketch-edit")).toBeVisible();
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-edit")).toBeHidden();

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

    await openEditDrawer(page);
    await page.locator("#description-input").fill("開き直しても残る説明");
    // ⌘/Ctrl+Enter で送れる (エディタの実行と同じ手つき)。
    await page.locator("#description-input").press("ControlOrMeta+Enter");
    await expect(page.locator("#sketch-edit")).toBeHidden();

    // 作品を開き直す。説明は D1 から戻ってくる (`/files` の応答の `sketch`)。
    await page.goto(`/edit?sketch=${id}`);
    await openEditDrawer(page);
    await expect(page.locator("#description-input")).toBeEnabled();
    await expect(page.locator("#description-input")).toHaveValue(
      "開き直しても残る説明"
    );

    await page.locator("#description-input").fill("   ");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-edit")).toBeHidden();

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

    await openEditDrawer(page);
    await page.locator("#tags-input").fill("e2e-info-keep");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-edit")).toBeHidden();

    await openEditDrawer(page);
    await expect(page.locator("#tags-input")).toHaveValue("e2e-info-keep");
    await page.locator("#description-input").fill("タグを残したまま");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-edit")).toBeHidden();

    await page.goto(`/s/${id}`);
    await expect(page.locator(".sketch-description")).toHaveText(
      "タグを残したまま"
    );
    await expect(page.locator(".sketch-tags a")).toHaveText(["e2e-info-keep"]);
  });
});

test.describe("エディタの「情報」と編集のドロワー (ADR 0110 決定 3)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("作品ページと同じ並びで行が出て、履歴・関連作品は作品ページの該当の所へ行く", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 作品の情報", "unlisted");

    const panel = await openInfoPanel(page);
    await expect(panel.locator("#sketch-info-title")).toHaveText(
      "E2E 作品の情報"
    );
    // 並びと見出しは作品ページと同じ定義 (sketch-page.spec.ts の同じ検査と対)。
    expect(
      (await panel.locator(".sketch-facts dt").allTextContents()).slice(0, 3)
    ).toEqual(["公開範囲", "ライセンス", "AI の関与"]);
    // 作者と更新は題の下の 1 行 (#549)。
    await expect(panel.locator("#sketch-info-byline a")).toHaveText("e2e-user");
    await expect(
      panel.locator("#sketch-info-byline .sketch-updated time")
    ).toBeVisible();
    // 公開範囲は見せるだけ。変える入口は帯の「共有」(ADR 0110 決定 2)。
    await expect(panel.locator("[data-fact='visibility']")).toHaveText(
      "限定公開"
    );
    // 書きかけから離れないよう、どれも別の窓で開く。
    for (const [selector, href] of [
      ["#sketch-history-link", new RegExp(`^/s/${id}#history$`)],
      ["#sketch-related-link", new RegExp(`^/s/${id}#related$`)],
      ["#sketch-gist", /^https:\/\/gist\.github\.com\//],
    ] as const) {
      const link = panel.locator(selector);
      await expect(link, selector).toBeVisible();
      await expect(link, selector).toHaveAttribute("href", href);
      await expect(link, selector).toHaveAttribute("target", "_blank");
    }
    // 情報から 2 手で削除の確認まで行く。
    await panel.locator("#sketch-delete-button").click();
    await answerConfirm(page, "やめる");
  });

  test("直した説明とタグは、その場で「情報」に出る", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 情報に反映", "unlisted");
    const panel = infoPanel(page);

    await openInfoPanel(page);
    await expect(panel.locator(".sketch-description")).toBeHidden();
    await page.keyboard.press("Escape");

    await openEditDrawer(page);
    await page.locator("#description-input").fill("ゆれる線の習作");
    await page.locator("#tags-input").fill("e2e-panel");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-edit")).toBeHidden();

    await openInfoPanel(page);
    await expect(panel.locator(".sketch-description")).toHaveText(
      "ゆれる線の習作"
    );
    await expect(panel.locator(".sketch-tags a")).toHaveText(["e2e-panel"]);
  });

  test("作品ページの「編集」は、エディタを開いて編集のドロワーを出す", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 作品ページから編集", "unlisted");
    await page.goto(`/s/${id}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();

    const panel = await openInfoPanel(page);
    await panel.locator("#sketch-info-edit").click();
    await expect(page).toHaveURL(new RegExp(`/edit\\?sketch=${id}`));
    await expect(page.locator("#sketch-edit")).toBeVisible();
    await expect(page.locator("#description-input")).toBeFocused();
    // 読み直しても開かないよう、`#` は外れる。
    expect(new URL(page.url()).hash).toBe("");
  });

  test("保存のボタンは開いたときから見え、書く欄はドロワーの幅に収まる (#549)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 下端の保存", "unlisted");

    await openEditDrawer(page);
    const drawer = page.locator("#sketch-edit");
    // 下端に固定しているので、スクロールせずに画面の中にある。
    await expect(drawer.locator("#sketch-info-confirm")).toBeInViewport({
      ratio: 1,
    });
    // 書く欄が自分の枠 (label) からはみ出さない。両側を見る。
    //
    // 欄と枠は**同じ瞬間に**測る (#564)。別々に測っていた頃は、CI で枠の右端が実行ごとに
    // 違い (1264 / 1267)、その間にドロワーが組み直されたぶんだけ欄が枠を越えたように見えて
    // 時々落ちていた。欄は枠の幅いっぱい (`width: 100%`) なので、同じ瞬間に測れば越えない。
    // 開く動き (有限のもの) が終わってから、1 回の evaluate で両方を読む。端数の位置は
    // 普通に出るので、0.5px 未満の差は越えたと数えない。
    await expect
      .poll(() =>
        drawer.evaluate((element) =>
          element
            .getAnimations({ subtree: true })
            .some(
              (animation) =>
                animation.playState === "running" &&
                animation.effect?.getComputedTiming().endTime !== Infinity
            )
        )
      )
      .toBe(false);
    for (const selector of ["#description-input", "#ai-involvement-select"]) {
      // 見えていない欄は大きさ 0 で測れてしまい、比べても何も確かめない。
      await expect(drawer.locator(selector), selector).toBeVisible();
      const rects = await drawer.locator(selector).evaluate((control) => {
        const cell = control.closest("label");
        if (cell === null) return null;
        const box = control.getBoundingClientRect();
        const frame = cell.getBoundingClientRect();
        return {
          left: box.left,
          right: box.right,
          cellLeft: frame.left,
          cellRight: frame.right,
        };
      });
      expect(rects, selector).not.toBeNull();
      if (rects === null) continue;
      expect(rects.left, selector).toBeGreaterThan(rects.cellLeft - 0.5);
      expect(rects.right, selector).toBeLessThan(rects.cellRight + 0.5);
    }
  });

  test("書いている途中に外側をクリックしても閉じず、Esc で閉じる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 閉じないドロワー", "unlisted");

    await openEditDrawer(page);
    const drawer = page.locator("#sketch-edit");
    await page.locator("#description-input").fill("書きかけ");
    // ドロワーの外 (帯の名前の欄) を押す。manual の popover なので閉じない。
    await projectName(page).click();
    // 見えているかでは測れない (閉じる動きの間は見えたまま)。開いている状態そのものを見る。
    // 外側のクリックで閉じるなら、クリックを終えた時点でもう閉じている。
    expect(
      await drawer.evaluate((element) => element.matches(":popover-open"))
    ).toBe(true);
    await expect(page.locator("#description-input")).toHaveValue("書きかけ");

    await page.locator("#description-input").press("Escape");
    await expect(drawer).toBeHidden();
  });

  test("開いている間は知らせがドロワーを避け、ほかのドロワーとは重ならない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 重ならないドロワー", "unlisted");

    const toastRight = () =>
      page
        .locator("#toast-container")
        .evaluate((element) => parseFloat(getComputedStyle(element).right));
    const closedRight = await toastRight();

    await openEditDrawer(page);
    const drawer = page.locator("#sketch-edit");
    // 幅 20rem (320px) のドロワーの左へ寄る (位置は滑らかに動くので、動き終わりを待つ)。
    await expect.poll(toastRight).toBeGreaterThan(closedRight + 300);

    // アセットを開くと編集のドロワーは閉じる (右端の同じ場所に出るため)。開くボタンは
    // 中央の作品メニューにあり、ドロワーに覆われない。
    await openAssets(page);
    await expect(drawer).toBeHidden();
    await expect(page.locator("#toast-container")).toBeAttached();

    // 逆向きも同じ。アセットを開いた上から編集を開くと、アセットは閉じる。「情報」の
    // ボタンは帯の右にあって全高のドロワーに覆われるので、キーボードで辿る人と同じく、
    // フォーカスを移して Enter で押す。
    await page.locator("#sketch-info-toggle").focus();
    await page.keyboard.press("Enter");
    await page.locator("#sketch-info-edit").click();
    await expect(drawer).toBeVisible();
    await expect(page.locator("#assets-panel-body")).toBeHidden();
  });
});
