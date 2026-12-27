/**
 * 操作モード (#178 / ADR 0031) の回帰テスト。
 *
 * 透過エディタは実行面を覆っていて、クリックとキー入力はエディタが受ける
 * (ADR 0028 で渡すのは移動だけ)。操作モードではエディタを退け、本物の入力を
 * スケッチへ届ける。フォーカスは本体 → ランナー → スケッチと 2 段の iframe を
 * 跨ぐので、途中のどこが切れても単体テストでは分からない。
 *
 * もう 1 つの肝は**戻る道**。スケッチにフォーカスがある間は本体に keydown が
 * 届かないので、⌘/Ctrl + `\` と ⌘/Ctrl + Enter だけはランナーが中継する。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  consolePanel,
  expectGeneration,
  fileTab,
  openEditor,
  previewFrame,
  readDraftFile,
  typeIntoEditor,
  openInspector,
} from "./helpers";

/**
 * クリックとキーを console へ書くスケッチ。素の JS で書く (p5 の版に依らない)。
 * `typeIntoEditor` は改行を挟むブロックを崩すので 1 行に収める。
 */
const INPUT_LOGGER =
  'window.addEventListener("pointerdown", () => console.log("e2e-pressed")); window.addEventListener("keydown", (e) => console.log("e2e-key:" + e.key));';

/** 書き換えて実行し、差し替わるまで待つ。 */
async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

/**
 * 今どちらのモードか。状態の正本 (`html[data-interact]`) と、それを映す
 * 表示モードの「コード」の押下表示 (操作モード = コードを隠している — ADR 0099 決定 4) と、
 * 上端の帯の下の文字の帯 (ADR 0069 決定 6) が揃っていること。
 */
async function expectInteract(page: Page, active: boolean): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute(
    "data-interact",
    String(active)
  );
  await expect(page.locator("#view-art")).toHaveAttribute(
    "aria-pressed",
    String(active)
  );
  const banner = page.locator("#interact-banner");
  if (active) {
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("操作モード");
    // 押す所を持たず、クリックは下の作品へ通す。
    await expect(banner).toHaveCSS("pointer-events", "none");
  } else {
    await expect(banner).toBeHidden();
  }
}

/** 実行面の中央 (エディタに覆われている場所)。 */
async function stageCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await previewFrame(page).boundingBox();
  if (box === null) throw new Error("実行 iframe が表示されていません");
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  };
}

/**
 * 実行面の中央をクリックし、スケッチに届くまで待つ。
 *
 * 実行し直した直後は切り替えの演出 (既定 400ms) の最中で、入ってくるスケッチは
 * 入力を受けない (下に潜っている間に横取りしないため — sketch-stage.ts)。その間の
 * クリックは出ていく方へ届くので、届くまで押し直す。
 */
async function clickSketchUntilPressed(page: Page): Promise<void> {
  const center = await stageCenter(page);
  await expect(async () => {
    await page.mouse.click(center.x, center.y);
    await expect(consolePanel(page)).toContainText("e2e-pressed", {
      timeout: 500,
    });
  }).toPass();
}

test.describe("操作モード", () => {
  test("普段はクリックもキーもスケッチへ届かない (前提)", async ({ page }) => {
    // 下のテストが「操作モードだから届いた」と言えるための対照。
    await openEditor(page);
    await runSketch(page, INPUT_LOGGER);

    const center = await stageCenter(page);
    await page.mouse.click(center.x, center.y);
    await page.keyboard.type("q");

    await expect(page.locator("#editor")).toContainText("q");
    await expect(consolePanel(page)).not.toContainText("e2e-pressed");
    await expect(consolePanel(page)).not.toContainText("e2e-key:");
  });

  test("ボタンで入ると、クリックがスケッチへ届き、キーはクリック無しで届く", async ({
    page,
  }) => {
    await openEditor(page);
    await runSketch(page, INPUT_LOGGER);
    // エディタの中身はモデルの値 (下書きに保存される値) で見る。画面の行
    // (`.view-lines`) は再描画の時点で空白が増えたり減ったりする (#369)。
    await expect.poll(() => readDraftFile(page)).toBe(INPUT_LOGGER);

    await openInspector(page, "view");
    await page.locator("#view-art").click();

    await expectInteract(page, true);
    // コードは隠れ (薄く残さない — ADR 0099 決定 4)、クリックは下へ通す。
    await expect(page.locator("#editor")).toHaveCSS("visibility", "hidden");
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "none");

    // フォーカスはスケッチへ渡っている (ランナーへの `focus` 指示)。指示は
    // postMessage で実行 iframe の中の作品の枠まで非同期に届くので、届くまで打ち直す
    // (`clickSketchUntilPressed` と同じ形。縁の枠の 0.2 秒の出入りを待っていた頃は、
    // その待ちがこの間を埋めていた)。クリックはしないので、キーがクリック無しで届く
    // ことは変わらず確かめられる。
    await expect(async () => {
      await page.keyboard.press("a");
      await expect(consolePanel(page)).toContainText("e2e-key:a", {
        timeout: 500,
      });
    }).toPass();

    await clickSketchUntilPressed(page);

    // コードには何も打たれていない。「保存がまだ来ていないだけ」と区別するため、
    // 編集に戻って印を書き足し、その印まで入った下書きが「元のコード + 印」ちょうどに
    // なることを見る。操作モードの間のキーがエディタへ漏れていれば、その文字が
    // 間に挟まってちょうどにはならない。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expectInteract(page, false);
    // 印が漏れの判定を誤らないよう、エディタへ戻れていること (⌘/Ctrl + \ で戻る 1 件と同じ確かめ) と
    // カーソルが行の末尾にあることをそろえてから打つ。
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
    await page.keyboard.press("End");
    await page.keyboard.type(" // e2e-end");
    await expect
      .poll(() => readDraftFile(page))
      .toBe(`${INPUT_LOGGER} // e2e-end`);
  });

  test("スケッチの中から ⌘/Ctrl + \\ で編集に戻り、そのまま書ける", async ({
    page,
  }) => {
    await openEditor(page);
    await runSketch(page, INPUT_LOGGER);

    // エディタにフォーカスがある状態からショートカットで入る (Monaco より先に受け取る)。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expectInteract(page, true);

    await clickSketchUntilPressed(page);

    // フォーカスはスケッチの文書にあり、本体には keydown が届かない。
    // ランナーが中継して戻す。ショートカットそのものはスケッチへは渡らない。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expectInteract(page, false);
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
    await expect(consolePanel(page)).not.toContainText("e2e-key:\\");

    // 戻ったらエディタへフォーカスが返り、そのまま書ける。
    await page.keyboard.type("// e2e-back");
    await expect(page.locator("#editor")).toContainText("e2e-back");
  });

  test("スケッチの中の ⌘/Ctrl + Enter は実行になる", async ({ page }) => {
    await openEditor(page);
    await runSketch(page, INPUT_LOGGER);

    await openInspector(page, "view");
    await page.locator("#view-art").click();
    await clickSketchUntilPressed(page);

    await page.keyboard.press("ControlOrMeta+Enter");
    await expectGeneration(page, 3);
    // 操作モードのまま (実行し直してもスケッチを触り続けられる)。
    await expectInteract(page, true);
  });

  test("「コード」を押すたびに出し入れが入れ替わり、出すとそのまま書ける", async ({
    page,
  }) => {
    await openEditor(page);
    await expectInteract(page, false);

    await openInspector(page, "view");
    await page.locator("#view-art").click();
    await expectInteract(page, true);

    await page.locator("#view-overlay").click();
    await expectInteract(page, false);
    await expect(page.locator("#editor")).toHaveCSS("visibility", "visible");
    await expect(page.locator("#editor")).toHaveCSS("pointer-events", "auto");
    await page.keyboard.type("// e2e-shown");
    await expect(page.locator("#editor")).toContainText("e2e-shown");
  });

  test("コードを隠している間はファイルのタブも隠れる (タブはコードの一部)", async ({
    page,
  }) => {
    await openEditor(page);
    await expect(fileTab(page, "sketch.js")).toBeVisible();

    await openInspector(page, "view");
    await page.locator("#view-art").click();
    await expectInteract(page, true);
    // 作品ページでコードを隠すとタブごと消えるのと同じ (ADR 0099 決定 4)。
    await expect(fileTab(page, "sketch.js")).toBeHidden();

    await page.locator("#view-overlay").click();
    await expectInteract(page, false);
    await expect(fileTab(page, "sketch.js")).toBeVisible();
  });
});
