/**
 * p5.js の補完 (Issue #104 / ADR 0021)。型定義から出る API の補完 (段階 1)・
 * 型の診断 (段階 2)・アセット名の補完 (段階 3)・文字列リテラルの型の引数の補完
 * (Issue #221)・index.html の src / href の補完 (Issue #220)・スニペット (Issue #194)・
 * 説明文のリファレンスへのリンク (Issue #195) を見る。
 *
 * 型定義を渡せているかは**実ブラウザでしか確かめられない**。Monaco の言語サービスは
 * ワーカーの中で動き、`addExtraLib` に渡した d.ts を TypeScript 自身が辿って
 * 初めて候補が出る。前処理そのもの (JSDoc の落とし方・URL の組み立て) は
 * apps/web/test/p5-types.test.ts が見る。
 *
 * 補完は**エディタの初期表示より後に効き始める** (型定義は動的 import で遅れて届く)
 * ので、候補が出るまで待つ形で書く。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  assetRow,
  closeAssets,
  editorHover as hover,
  hoverIdentifier,
  login,
  openAssets,
  openEditor,
  openFile,
  openSettings,
  readStoredDraft,
  settingControl,
  typeIntoEditor,
} from "./helpers";

/** 補完のポップアップ。Monaco は表示中だけ `.visible` を付ける。 */
const suggestWidget = (page: Page) => page.locator(".suggest-widget.visible");

/** 補完リスト。 */
const suggestions = (page: Page) =>
  suggestWidget(page).locator(".monaco-list-row");

/** 補完リストのうち、その名前を持つ候補。 */
const suggestionNamed = (page: Page, name: string) =>
  suggestions(page).filter({ hasText: name });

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
    // 利用者が自分で書いた関数もファイルを跨いで候補に出る。**Monaco は何も
    // 設定せずにこうなる** (0.56 で `setEagerModelSync` は真偽どちらでも同じだった。
    // 0.58 でも同じ) ので、これは今の振る舞いを固定する回帰テスト。ワーカーへ送るモデルを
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

/** 2x1 の PNG。アセットとして持ち込む種。 */
const DOT_PNG = readFileSync(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

interface Upload {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

/**
 * 毎回違う中身の PNG。
 *
 * ローカルの D1 / R2 は `--persist-to` で実行をまたいで残る。中身が同じなら sha256 も
 * 同じで、同じ名前の 2 つを別のアセットとして持ち込めない (asset-panel.spec.ts と
 * 同じ理由)。PNG の復号は `IEND` で終わるので、後ろに乱数を足しても画像のまま。
 */
function pngUpload(name: string): Upload {
  return {
    name,
    mimeType: "image/png",
    buffer: Buffer.concat([DOT_PNG, randomBytes(16)]),
  };
}

/** 毎回違う中身のテキスト。画像ではないアセットの代表。 */
function textUpload(name: string): Upload {
  return {
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(`${randomUUID()}\n`, "utf8"),
  };
}

/** 画面から持ち込む (asset-panel.spec.ts と同じ道)。 */
async function bringIn(page: Page, upload: Upload): Promise<void> {
  await openAssets(page);
  await page.locator("#assets-picker").setInputFiles(upload);
  await expect(assetRow(page, upload.name)).toBeVisible();
  await closeAssets(page);
}

/**
 * 補完を明示的に呼ぶ (Ctrl+Space)。
 *
 * 「候補に出ない」を確かめるための足場。何も打たずに待つだけでは、出ていないのか
 * まだ出ていないのかを区別できない。呼べば**ポップアップは必ず出る** (候補が無ければ
 * その旨が出る) ので、出たポップアップの中に無いことを見られる。
 *
 * 修飾キーは `editorModifier` で引かない。Monaco の割り当ては mac でも Ctrl+Space。
 */
async function invokeSuggestions(page: Page): Promise<void> {
  await page.keyboard.press("Control+Space");
  await expect(suggestWidget(page)).toBeVisible();
}

/**
 * アセット名の補完 (Issue #104 の段階 3)。
 *
 * どこで出すか・何を出すかの境界は apps/web/test/loader-completion.test.ts が見る。
 * ここでしか確かめられないのは、**Monaco の中で実際に出て、選ぶと入るか** —
 * 引用符で起動すること、打った文字で絞り込まれること、持ち込み・削除に追従すること。
 */
test.describe("アセット名の補完 (Issue #104 の段階 3)", () => {
  test("読み込み関数の文字列の中で、形式の合うアセットの名前が出る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, pngUpload("cat.png"));
    await bringIn(page, textUpload("words.txt"));

    // 引用符を打った時点で出る。Monaco は引用符を自動で閉じるので、カーソルは
    // `loadImage("|")` の位置にいる。
    await typeIntoEditor(page, 'loadImage("');
    await expect(suggestionNamed(page, "cat.png")).toBeVisible();
    // 対照: 同じリストに、形式の合わないアセットは並ばない (`loadImage` は画像だけ)。
    await expect(suggestionNamed(page, "words.txt")).toHaveCount(0);

    // 選ぶと名前が文字列の中に入る。
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor .view-lines")).toContainText(
      'loadImage("cat.png")'
    );

    // 逆向きの対照: テキストを読む関数には、テキストだけが出る。
    await typeIntoEditor(page, 'loadStrings("');
    await expect(suggestionNamed(page, "words.txt")).toBeVisible();
    await expect(suggestionNamed(page, "cat.png")).toHaveCount(0);
  });

  test("読み込み関数でない文字列と、2 つ目以降の引数には出ない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, pngUpload("cat.png"));

    // 出る側を先に確かめる。ここが通らないと、下の「出ない」は何も言っていない。
    await typeIntoEditor(page, 'loadImage("');
    await expect(suggestionNamed(page, "cat.png")).toBeVisible();

    await typeIntoEditor(page, 'text("');
    await invokeSuggestions(page);
    await expect(suggestionNamed(page, "cat.png")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await typeIntoEditor(page, 'loadImage("cat.png", "');
    await invokeSuggestions(page);
    await expect(suggestionNamed(page, "cat.png")).toHaveCount(0);
  });

  test("打った文字で絞り込め、アセットを外すと候補から消える", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, pngUpload("cat.png"));
    await bringIn(page, pngUpload("dog.png"));

    // 文字列の中で打ち進めると、打った分で絞り込まれる。
    await typeIntoEditor(page, 'loadImage("do');
    await expect(focusedSuggestion(page)).toContainText("dog.png");
    await expect(suggestionNamed(page, "cat.png")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 一覧のコピーを持っていれば、ここで古い名前が残る。
    await openAssets(page);
    await assetRow(page, "dog.png").locator(".assets-remove").click();
    await expect(assetRow(page, "dog.png")).toHaveCount(0);
    await closeAssets(page);

    await typeIntoEditor(page, 'loadImage("');
    await expect(suggestionNamed(page, "cat.png")).toBeVisible();
    await expect(suggestionNamed(page, "dog.png")).toHaveCount(0);
  });
});

/**
 * 文字列リテラルの型を持つ引数の候補 (Issue #221)。
 *
 * いつ訊くか・何を残すかの境界は apps/web/test/string-literal-completion.test.ts が
 * 見る。ここでしか確かめられないのは、**言語サービスが実際にリテラルの候補を返し、
 * 引用符だけでポップアップが開くか** —と、Ctrl+Space で TypeScript アダプタの候補と二重に
 * 並ばないこと (code-editor.ts の配線)。
 *
 * 型定義は遅れて届き、引用符で起きるのは打った 1 回きりなので、先に届くのを待つ。
 */
test.describe("文字列リテラルの型の引数の補完 (Issue #221)", () => {
  test("引用符を打った時点で textAlign の候補が出て、選ぶと文字列の中に入る", async ({
    page,
  }) => {
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");

    // Ctrl+Space を押さない。Monaco は引用符を自動で閉じるので、カーソルは
    // `textAlign("|")` の位置にいる。
    await typeIntoEditor(page, 'textAlign("');
    await expect(suggestionNamed(page, "left")).toBeVisible();
    await expect(suggestionNamed(page, "center")).toBeVisible();
    await expect(suggestionNamed(page, "right")).toBeVisible();

    await typeIntoEditor(page, 'textAlign("ri');
    await expect(focusedSuggestion(page)).toContainText("right");
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor .view-lines")).toContainText(
      'textAlign("right")'
    );
  });

  test("関係の無い文字列では出ない", async ({ page }) => {
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");

    // 出る側を先に確かめる。ここが通らないと、下の「出ない」は何も言っていない。
    await typeIntoEditor(page, 'textAlign("');
    await expect(suggestionNamed(page, "left")).toBeVisible();
    await page.keyboard.press("Escape");

    // 初学者の `text("Hello")` の入力を邪魔しない: 引用符ではポップアップが開かない。
    await typeIntoEditor(page, 'text("');
    // 出るなら出ているはずの時間を置いてから見る (上の textAlign はすぐ出る)。
    await page.waitForTimeout(1500);
    await expect(suggestWidget(page)).toBeHidden();

    // 呼んでもリテラルの候補は無い。
    await invokeSuggestions(page);
    await expect(suggestionNamed(page, "left")).toHaveCount(0);
  });

  test("Ctrl+Space で呼んでも、同じ候補が二重に並ばない", async ({ page }) => {
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");

    await typeIntoEditor(page, 'textAlign("');
    await expect(suggestionNamed(page, "left")).toBeVisible();
    await page.keyboard.press("Escape");

    // Ctrl+Space では TypeScript アダプタが答える。こちらも答えると 2 件になる。
    await invokeSuggestions(page);
    await expect(suggestionNamed(page, "left")).toHaveCount(1);
  });
});

/**
 * index.html の `src` / `href` の補完 (Issue #220)。
 *
 * どこで出すか・何を出すかの境界は apps/web/test/html-reference-completion.test.ts が
 * 見る。ここでしか確かめられないのは、**HTML のモデルで実際に引用符から出て、選ぶと
 * 入るか**と、Monaco の HTML 言語サービスの候補とどう並ぶか。
 */
test.describe("index.html の src / href の補完 (Issue #220)", () => {
  test("script には JavaScript、link には CSS のファイル名が出て、選ぶと入る", async ({
    page,
  }) => {
    await openEditor(page);
    await openFile(page, "index.html");

    // Monaco は引用符を自動で閉じるので、カーソルは `src="|"` の位置にいる。
    await typeIntoEditor(page, '<script src="');
    await expect(suggestionNamed(page, "sketch.js")).toBeVisible();
    // 形式の合わないファイルは並ばない。HTML 言語サービスも `src` の値には何も
    // 出さないので、ポップアップに並ぶのはこちらの 1 件だけ。
    await expect(suggestions(page)).toHaveCount(1);

    await page.keyboard.press("Enter");
    await expect(page.locator("#editor .view-lines")).toContainText(
      '<script src="sketch.js"'
    );

    await typeIntoEditor(page, '<link rel="stylesheet" href="');
    await expect(suggestionNamed(page, "style.css")).toBeVisible();
    await expect(suggestionNamed(page, "sketch.js")).toHaveCount(0);
  });

  test("img には画像のアセットが出て、関係の無い属性には出ない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, pngUpload("cat.png"));
    await openFile(page, "index.html");

    await typeIntoEditor(page, '<img src="');
    await expect(suggestionNamed(page, "cat.png")).toBeVisible();
    await expect(suggestionNamed(page, "sketch.js")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 出る側を確かめた上で、関係の無い属性では呼んでも出ない。
    await typeIntoEditor(page, '<img alt="');
    await invokeSuggestions(page);
    await expect(suggestionNamed(page, "cat.png")).toHaveCount(0);
  });
});

/**
 * `mousePressed` の骨組みの説明。型定義の同じ名前の候補 (関数の `mousePressed`) とは
 * 名前で見分けられないので、骨組みの行はこの説明で引く
 * (apps/web/src/scripts/editor/snippet-completion.ts の一覧と揃える)。
 */
const MOUSE_PRESSED_SNIPPET = "マウスのボタンを押したとき";
const MOUSE_DRAGGED_SNIPPET = "ボタンを押したまま動かしたとき";

/**
 * `sketch.js` の今の中身。下書きの保存 (IndexedDB) から読む。
 *
 * 画面の行 (`.view-lines`) からは**字下げと行の並びが読めない** (空白は詰められ、
 * 行の DOM は見た目の順に並ばない)。骨組みが入った後の形はここで見る。
 */
async function sketchSource(page: Page): Promise<string | null> {
  const draft = (await readStoredDraft(page)) as {
    files?: Record<string, string>;
  } | null;
  return draft?.files?.["sketch.js"] ?? null;
}

/**
 * p5 のスニペット (Issue #194)。
 *
 * どこで出すか・何を出すかの境界は apps/web/test/snippet-completion.test.ts が見る。
 * ここでしか確かめられないのは、**型定義の候補と同じリストにどう並び、選ぶと
 * どう入るか** — 骨組みが先頭に立つこと、字下げとカーソルの位置、作品の他のファイルを
 * 見て出し分けること (code-editor.ts の配線)。
 */
test.describe("p5 のスニペット (Issue #194)", () => {
  test("関数の外で mouse と打つと mousePressed の骨組みが先頭に出て、選ぶと関数の形で入る", async ({
    page,
  }) => {
    await openEditor(page);
    // 型定義が届いてから打つ。届く前は骨組みしか並ばず、「型定義の候補より先」を
    // 見たことにならない。
    await waitForP5Types(page, "sketch.js");

    await typeIntoEditor(page, "mouse");
    await expect(focusedSuggestion(page)).toContainText("mousePressed");
    await expect(focusedSuggestion(page)).toContainText(MOUSE_PRESSED_SNIPPET);
    // 型定義の候補も同じリストに残っている (骨組みが押しのけていない)。
    await expect(suggestionNamed(page, "mouseIsPressed")).toBeVisible();

    // 選ぶと関数の形で入り、カーソルは本体の中に立つ。続けて打ったものが、
    // 1 段字下げされて閉じ括弧の手前に入る。
    await page.keyboard.press("Enter");
    await page.keyboard.type("noLoop();");
    await expect
      .poll(() => sketchSource(page))
      .toBe("function mousePressed() {\n  noLoop();\n}");
  });

  test("関数の中では骨組みが出ない", async ({ page }) => {
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");

    // 出る側を先に確かめる。ここが通らないと、下の「出ない」は何も言っていない。
    await typeIntoEditor(page, "mouse");
    await expect(suggestionNamed(page, MOUSE_PRESSED_SNIPPET)).toBeVisible();
    await page.keyboard.press("Escape");

    // 関数の中で同じ `mouse`。型定義の候補は出るが、骨組みは並ばない
    // (骨組みは並べば先頭なので、見えている行に無ければ無い)。
    await typeIntoEditor(page, "function draw() {\nmouse");
    await expect(suggestionNamed(page, "mouseIsPressed")).toBeVisible();
    await expect(suggestionNamed(page, MOUSE_PRESSED_SNIPPET)).toHaveCount(0);
    await expect(suggestionNamed(page, MOUSE_DRAGGED_SNIPPET)).toHaveCount(0);
  });

  test("別のファイルに書いてある関数の骨組みは出ない", async ({ page }) => {
    // p5 が呼ぶ関数はファイルを跨いで 1 つ。2 つ目を書くと後ろが前を上書きするので、
    // 作品のどこかに定義があれば骨組みを出さない。
    await openEditor(page);
    await waitForP5Types(page, "sketch.js");

    await addFile(page, "other.js");
    await typeIntoEditor(page, "function mousePressed() {}");

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "mouse");
    // 先頭は、まだ書かれていない次の骨組み。
    await expect(focusedSuggestion(page)).toContainText("mouseDragged");
    await expect(focusedSuggestion(page)).toContainText(MOUSE_DRAGGED_SNIPPET);
    await expect(suggestionNamed(page, MOUSE_PRESSED_SNIPPET)).toHaveCount(0);
  });
});

/** p5.js のリファレンス。説明文のリンクの行き先 (vite/p5-reference-links.ts)。 */
const REFERENCE = "https://p5js.org/reference/";

/**
 * 説明文からリファレンスへ飛ぶ (Issue #195)。
 *
 * 2 系の説明文の相対リンク (`<a href="#/p5/colorMode">`) は、型定義を束ねるときに
 * Markdown のリンクへ書き換えてある。書き換えの規則は apps/web/test/p5-reference-links.test.ts
 * が見る。ここで見るのは、**Monaco がそれを押せるリンクとして描き、押すと別のタブで
 * 開く**こと (エディタの作業を失わない)。
 */
test.describe("リファレンスへのリンク (Issue #195)", () => {
  test.beforeEach(async ({ context }) => {
    // 外へは繋がない。押した先は、開いたタブの URL で確かめる。
    await context.route(`${REFERENCE}**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "stub" })
    );
  });

  test("fill のホバーにリファレンスへのリンクが出て、押すと別のタブで開く", async ({
    page,
    context,
  }) => {
    await openEditor(page);
    // 型定義が届いてからホバーする。届く前の `fill` には説明文が無い。
    await typeIntoEditor(page, "fil");
    await expect(focusedSuggestion(page)).toContainText("fill");
    await page.keyboard.type("l");
    await page.keyboard.press("Escape");
    await hoverIdentifier(page, "fill");

    const link = hover(page).getByRole("link", { name: "colorMode()" }).first();
    await expect(link).toHaveAttribute("href", `${REFERENCE}p5/colorMode/`);
    // 押せるのはリファレンスへのリンクだけ。元の HTML のタグは文字として残らない。
    for (const href of await hover(page)
      .locator("a")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("href") ?? "")
      )) {
      expect(href.startsWith(REFERENCE)).toBe(true);
    }
    await expect(hover(page)).not.toContainText("<a");

    const editorUrl = page.url();
    const opened = context.waitForEvent("page");
    await link.click();
    const tab = await opened;
    await tab.waitForURL(`${REFERENCE}p5/colorMode/`);
    // エディタのタブはその場に残る。
    expect(page.url()).toBe(editorUrl);
    await expect(page.locator("#editor .view-lines")).toContainText("fill");
  });

  test("補完の詳細にも同じリンクが出る", async ({ page }) => {
    await openEditor(page);
    await typeIntoEditor(page, "fil");
    await expect(focusedSuggestion(page)).toContainText("fill");

    // 詳細のパネルを開く (Monaco の既定は閉じている。mac でも Ctrl+Space)。
    await page.keyboard.press("Control+Space");

    await expect(
      page.locator(".suggest-details a", { hasText: "colorMode()" }).first()
    ).toHaveAttribute("href", `${REFERENCE}p5/colorMode/`);
  });
});
