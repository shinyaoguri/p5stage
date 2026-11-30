/**
 * p5.js の補完 (Issue #104 の段階 1 / ADR 0021)。
 *
 * 型定義を渡せているかは**実ブラウザでしか確かめられない**。Monaco の言語サービスは
 * ワーカーの中で動き、`addExtraLib` に渡した d.ts を TypeScript 自身が辿って
 * 初めて候補が出る。前処理そのもの (JSDoc の落とし方・URL の組み立て) は
 * apps/web/test/p5-types.test.ts が見る。
 *
 * 補完は**エディタの初期表示より後に効き始める** (型定義は動的 import で遅れて届く)
 * ので、候補が出るまで待つ形で書く。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  openEditor,
  openFile,
  openSettings,
  settingControl,
  typeIntoEditor,
} from "./helpers";

/** 補完リスト。Monaco は表示中だけ `.visible` を付ける。 */
const suggestions = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row");

/** いま選ばれている候補。絞り込みの結果はここに出る。 */
const focusedSuggestion = (page: Page) =>
  page.locator(".suggest-widget.visible .monaco-list-row.focused");

/** 引数のヒント (シグネチャヘルプ)。 */
const parameterHints = (page: Page) =>
  page.locator(".parameter-hints-widget.visible");

test.describe("p5.js の補完", () => {
  test("グローバル API が候補に出る", async ({ page }) => {
    await openEditor(page);
    await typeIntoEditor(page, "createCan");

    await expect(focusedSuggestion(page)).toContainText("createCanvas");
  });

  test("引数のヒントに p5 のシグネチャが出る", async ({ page }) => {
    await openEditor(page);
    // 候補が出るところまで待ってから打つ。型定義が届く前だと引数のヒントも出ない。
    await typeIntoEditor(page, "fil");
    await expect(focusedSuggestion(page)).toContainText("fill");

    await page.keyboard.press("Escape");
    // `fill` は 6 つのオーバーロードを持ち、引数が無いうちは `fill()` が選ばれる。
    // 引数を 3 つ並べて、RGB の形 (v1, v2, v3, alpha?) に絞り込ませる。
    await page.keyboard.type("l(1, 2, ");

    await expect(parameterHints(page)).toContainText("v3: number");
  });

  test("戻り値のメソッドまで辿れる", async ({ page }) => {
    // `p5.Vector` は global.d.ts ではなく src/**/*.d.ts 側にある。ここが出るかが
    // 「パッケージ一式を渡せているか」の判定になる (global.d.ts だけでは出ない)。
    await openEditor(page);
    await typeIntoEditor(page, "createVec");
    await expect(focusedSuggestion(page)).toContainText("createVector");

    await page.keyboard.press("Escape");
    await page.keyboard.type("tor().mul");

    await expect(focusedSuggestion(page)).toContainText("mult");
  });

  test("別のファイルに書いた関数も候補に出る", async ({ page }) => {
    // `import`/`export` を含まない JS はグローバルスクリプト扱いになるので、
    // 利用者が自分で書いた関数もファイルを跨いで候補に出る。**Monaco 0.56 では
    // 何も設定せずにこうなる** (`setEagerModelSync` は真偽どちらでも同じだった)
    // ので、これは今の振る舞いを固定する回帰テスト。ワーカーへ送るモデルを
    // 絞る変更 (#18) を入れたときに、ここが落ちて気付ける。
    await openEditor(page);
    await addFile(page, "other.js");
    await typeIntoEditor(page, "function helperFromOtherFile() {}");

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "helperFromOther");

    await expect(focusedSuggestion(page)).toContainText("helperFromOtherFile");
  });

  test("既定のテンプレートに赤線が出ない", async ({ page }) => {
    // 意味解析は既定で止めてある (段階 2 で設定から戻せるようにした)。下の
    // 「診断をオンにしても」と対で、**どちらでも**既定テンプレートは赤線ゼロ。
    await openEditor(page);

    // 型定義が届いた状態で数えたいが、`sketch.js` は既定のまま残す必要がある。
    // 別ファイルで候補が出るのを待ってから戻る。
    await addFile(page, "probe.js");
    await typeIntoEditor(page, "createCan");
    await expect(suggestions(page).first()).toBeVisible();
    await page.keyboard.press("Escape");

    await openFile(page, "sketch.js");

    await expect(page.locator("#editor .view-lines")).toContainText(
      "createCanvas(windowWidth, windowHeight)"
    );
    await expect(page.locator("#editor .squiggly-error")).toHaveCount(0);
  });
});

/** 型定義が届くまで待つ (補完の候補が出れば届いている)。開いていたファイルへ戻る。 */
async function waitForP5Types(page: Page, back: string): Promise<void> {
  await addFile(page, "probe.js");
  await typeIntoEditor(page, "createCan");
  await expect(suggestions(page).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await openFile(page, back);
}

/** 設定パネルで型の診断を切り替える (Issue #104 の段階 2)。 */
async function setSemanticDiagnostics(page: Page, on: boolean): Promise<void> {
  await openSettings(page);
  const toggle = await settingControl(page, "semanticDiagnostics");
  if (on) await toggle.check();
  else await toggle.uncheck();
  await page.keyboard.press("Escape");
}

const squiggles = (page: Page) => page.locator("#editor .squiggly-error");

test.describe("型の診断 (Issue #104 の段階 2)", () => {
  test("既定はオフ: 打ち間違いにも赤線は出ない", async ({ page }) => {
    // instance mode や型定義の無いライブラリを使う人に誤検知を見せないため。
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");
    await openSettings(page);
    await expect(
      await settingControl(page, "semanticDiagnostics")
    ).not.toBeChecked();
    await page.keyboard.press("Escape");

    await typeIntoEditor(page, "circl(1, 2, 3);");
    // 意味解析が走っていれば出ているはずの時間を置いてから数える。
    await page.waitForTimeout(1500);
    await expect(squiggles(page)).toHaveCount(0);
  });

  test("オンにしても既定のテンプレートに赤線が出ない", async ({ page }) => {
    // 型定義は p5 2 系 (ADR 0030)。`let img;` を暗黙の any に、`select()` の戻り値を
    // null かもしれない値にしないよう緩めてある (code-editor.ts)。
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");
    await setSemanticDiagnostics(page, true);

    await expect(page.locator("#editor .view-lines")).toContainText(
      "createCanvas(windowWidth, windowHeight)"
    );
    await page.waitForTimeout(1500);
    await expect(squiggles(page)).toHaveCount(0);
  });

  test("オンにすると打ち間違いと引数の不足に赤線が出て、オフに戻すと消える", async ({
    page,
  }) => {
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");
    await setSemanticDiagnostics(page, true);

    // 名前の打ち間違い (Cannot find name)。
    await typeIntoEditor(page, "circl(1, 2, 3);");
    await expect(squiggles(page)).not.toHaveCount(0);

    // 引数の不足 (circle は x, y, d の 3 つ)。
    await typeIntoEditor(page, "circle(1, 2);");
    await expect(squiggles(page)).not.toHaveCount(0);

    // p5 の書き方で必ず出る誤検知は出ない。
    await typeIntoEditor(
      page,
      'let img; function setup() { createCanvas(100, 100); img = createGraphics(10, 10); select("#box").mousePressed(() => {}); }'
    );
    await page.waitForTimeout(1500);
    await expect(squiggles(page)).toHaveCount(0);

    await typeIntoEditor(page, "circl(1, 2, 3);");
    await expect(squiggles(page)).not.toHaveCount(0);
    await setSemanticDiagnostics(page, false);
    await expect(squiggles(page)).toHaveCount(0);
  });
});
