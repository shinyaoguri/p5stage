/**
 * 設定パネル (1-5) の回帰テスト。
 *
 * 値の検証と CSS 変数の組み立ては settings.test.ts / settings-apply.test.ts が持つ。
 * ここで見るのは適用先が層で分かれていること — CSS でしか触れないものは
 * CSS 変数へ、Monaco が自前で管理するものは Monaco のオプションへ — と、
 * 変更が即座に効いてリロードを跨いで残ること。
 *
 * 加えて、パネルとしての振る舞い (#41 の 4): 右端に貼り付く全高のドロワーであること、
 * 群がアコーディオンであること、閉じるボタンに手が届くこと。群が「自分の見え方」と
 * 「新しい作品の既定」の 2 節に分かれていること (#313)。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { FAKE_LOGIN_COOKIE } from "./fake-github/viewer";
import {
  accountMenuToggle,
  login,
  openEditor,
  openInspector,
  openSettings,
  readStoredSettings,
  replaceEditorContent,
  settingControl,
  settingsDrawer,
  useFreshViewer,
  useSyncedSettings,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";
import { setTheme } from "./theme";

/** 右のパネルの「表示」のタブのスライダー。書体まわりはここだけにある (#1275)。 */
async function viewSlider(
  page: Page,
  key: "fontSize" | "textShadowBlur"
): Promise<Locator> {
  await openInspector(page, "view");
  return page.locator(`[data-param="${key}"]`);
}

/** 行の高さは既定 1.5 なので、文字サイズから行の高さが決まる。 */
const lineHeightFor = (fontSize: number) => `${fontSize * 1.5}px`;

test.describe("エディタ設定", () => {
  test("文字サイズの変更は即座に効き、リロードしても残る", async ({ page }) => {
    await openEditor(page);

    await (await viewSlider(page, "fontSize")).fill("28");

    // 書体まわりは Monaco が自前で持つので、CSS 変数ではなく実際の行に出る。
    const line = page.locator("#editor .view-line").first();
    await expect(line).toHaveCSS("font-size", "28px");
    await expect(line).toHaveCSS("line-height", lineHeightFor(28));

    // 書き込みは間引かれるので、着地を待ってからリロードする。待たずに
    // リロードしたときの取りこぼし (#26) は下のテストが別に見る。ここで待つのは、
    // 普段の保存先 (IndexedDB) から復元できることを切り分けて確かめるため。
    await expect
      .poll(async () => {
        const stored = (await readStoredSettings(page)) as {
          fontSize?: number;
        } | null;
        return stored?.fontSize ?? null;
      })
      .toBe(28);

    await page.reload();
    await expect(page.locator("#editor .view-line").first()).toHaveCSS(
      "font-size",
      "28px"
    );
  });

  test("変えた直後にリロードしても残る (#26)", async ({ page }) => {
    await openEditor(page);

    await (await viewSlider(page, "fontSize")).fill("28");
    await expect(page.locator("#editor .view-line").first()).toHaveCSS(
      "font-size",
      "28px"
    );

    // 間引き (300ms) の着地を待たない。IndexedDB への書き込みはページの破棄に
    // 追い越されるので、離脱間際に localStorage へ逃がした分から戻る。
    await page.reload();
    await expect(page.locator("#editor .view-line").first()).toHaveCSS(
      "font-size",
      "28px"
    );

    // 引き継ぎが済めば保存先は IndexedDB の 1 つに戻る。
    await expect
      .poll(async () => {
        const stored = (await readStoredSettings(page)) as {
          fontSize?: number;
        } | null;
        return stored?.fontSize ?? null;
      })
      .toBe(28);
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("p5stage:settings-rescue"))
      )
      .toBeNull();
  });

  test("影のぼかしは CSS 変数として当たり、コードの文字に影が付く", async ({
    page,
  }) => {
    await openEditor(page);

    await (await viewSlider(page, "textShadowBlur")).fill("5");

    // CSS でしか触れない層。Monaco のオプションと二重に指定しない (ADR 0076)。
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue(
            "--editor-text-shadow"
          )
        )
      )
      .toBe("var(--code-shadow-edge), 0 0 5px var(--bg), 0 0 5px var(--bg)");
    // 影は行の層から文字へ継承される。地は敷かない (札をやめた — ADR 0076)。
    // 作品の明るさに合わせている間は、塗るほうが影も持つ (ADR 1276)。
    await page.locator("#inspect-adapt-color").uncheck();
    const line = page.locator("#editor .view-line > span").first();
    await expect(line).toHaveCSS("text-shadow", /5px/);
    await expect(line).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test("明のときだけ、コードの影の手前に 1px の縁が入る (#598)", async ({
    page,
  }) => {
    // 紙の影は 2 重のぼかしだけでは淡いにじみになるので、明のときだけ縁を締める。
    // 暗の見え方は変えない (縁は色の無い影)。
    const line = page.locator("#editor .view-line > span").first();
    await setTheme(page, "light");
    await openEditor(page);
    await (await viewSlider(page, "textShadowBlur")).fill("3");
    await page.locator("#inspect-adapt-color").uncheck();
    await expect(line).toHaveCSS(
      "text-shadow",
      /^rgb\(246, 246, 241\) 0px 0px 1px, (rgb\(246, 246, 241\) 0px 0px 1px, ){2}/
    );
    await setTheme(page, "dark");
    await expect(line).toHaveCSS(
      "text-shadow",
      /^rgba\(0, 0, 0, 0\) 0px 0px 0px, /
    );
    await expect(line).not.toHaveCSS("text-shadow", /0px 0px 1px/);
  });

  test("括弧の色分けはモデル側で無効になっている", async ({ page }) => {
    await openEditor(page);

    // 括弧の色分けは**エディタではなくモデルのオプション**で決まる (#22)。
    // `monaco.editor.create()` に `bracketPairColorization` を渡しても
    // `getOption` が false を返すだけで装飾は出続けるので、層を取り違えていないか
    // ここで見る。
    const editor = page.locator("#editor");

    // 画面に括弧が出ていることを先に確かめる。出ていなければ下の 0 件は
    // 「色分けされていない」ではなく「見るものが無い」になる。
    await expect(editor.locator(".view-line").first()).toBeVisible();
    expect(await editor.locator(".view-lines").innerText()).toContain("(");

    // 色ではなく装飾の有無で見る (テーマごとに色が変わるため)。クラス名の
    // 出どころは Monaco の colorizedBracketPairsDecorationProvider
    // (`bracket-highlighting-${level % 30}`)。Monaco を上げるときは名前が
    // 変わっていないか確かめる。
    await expect(
      editor.locator('[class*="bracket-highlighting-"]')
    ).toHaveCount(0);
  });

  test("「既定に戻す」で見た目が戻る", async ({ page }) => {
    await openEditor(page);

    await (await viewSlider(page, "fontSize")).fill("28");
    await expect(page.locator("#editor .view-line").first()).toHaveCSS(
      "font-size",
      "28px"
    );

    await openSettings(page);
    await settingsDrawer(page).locator(".settings-panel-reset").click();

    await expect(page.locator("#editor .view-line").first()).toHaveCSS(
      "font-size",
      "14px"
    );
    await expect(page.locator('[data-param="fontSize"]')).toHaveValue("14");
  });

  test("Escape で閉じ、フォーカスは開いたボタンへ戻る", async ({ page }) => {
    await openEditor(page);
    await openSettings(page);

    await (await settingControl(page, "fontWeight")).press("Escape");

    // スケッチの上に重なる面なので、「消して手元を見たい」がすぐ叶うようにする。
    await expect(settingsDrawer(page)).toBeHidden();
    // 開けた項目は閉じた右端のメニューの中にあるので、フォーカスはその
    // 開閉ボタンへ返る (#87 の段階 5 — 押せない項目へは返さない)。
    await expect(accountMenuToggle(page)).toBeFocused();
  });

  test("閉じるボタンでも閉じ、フォーカスは開いたボタンへ戻る", async ({
    page,
  }) => {
    await openEditor(page);
    await openSettings(page);

    // 開いたドロワーの中にも閉じるボタンが要る。全高のドロワーに隠れて、開けた歯車は遠い
    // (しかもメニューの中なので、開き直すところから始めることになる)。
    await settingsDrawer(page).locator(".settings-panel-close").click();

    await expect(settingsDrawer(page)).toBeHidden();
    // 閉じたドロワーは inert になる。中にフォーカスを取り残さない。
    await expect(accountMenuToggle(page)).toBeFocused();
  });

  test("右のパネルの「表示」からも開け、閉じるとその行へ戻る (#1376)", async ({
    page,
  }) => {
    await openEditor(page);
    await openInspector(page, "view");
    await page.locator("#more-settings").press("Enter");
    await expect(settingsDrawer(page)).toBeVisible();
    // キーボードのまま、開いた面の中へ進める。
    await expect(settingsDrawer(page).locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(settingsDrawer(page)).toBeHidden();
    await expect(page.locator("#more-settings")).toBeFocused();
  });

  test("足した項目は読み直さずに効き、既定に戻すと元の見え方になる (#1376)", async ({
    page,
  }) => {
    await openEditor(page);
    const editor = page.locator("#editor");
    const code = editor.locator(".view-lines");
    const numbers = editor.locator(".margin-view-overlays .line-numbers");
    const before = await editor.boundingBox();
    await expect(numbers.first()).toBeVisible();

    await openSettings(page);
    await (await settingControl(page, "lineNumbers")).selectOption("off");
    await expect(numbers).toHaveCount(0);
    await (await settingControl(page, "codeOpacity")).fill("0.6");
    await expect(code).toHaveCSS("opacity", "0.6");
    await (await settingControl(page, "letterSpacing")).fill("2");
    await expect(editor.locator(".view-line").first()).toHaveCSS(
      "letter-spacing",
      "2px"
    );
    await (await settingControl(page, "edgePadding")).fill("60");
    await expect
      .poll(async () => (await editor.boundingBox())!.x - before!.x)
      .toBe(28);
    await (await settingControl(page, "bracketColors")).check();
    await expect(
      editor.locator('[class*="bracket-highlighting-"]').first()
    ).toBeVisible();
    await (await settingControl(page, "scrollBeyondLastLine")).check();

    await expect
      .poll(async () => (await readStoredSettings(page)) as object)
      .toMatchObject({ bracketColors: true, scrollBeyondLastLine: true });
    await page.reload();
    await expect(code).toHaveCSS("opacity", "0.6");
    await expect(numbers).toHaveCount(0);

    await openSettings(page);
    await settingsDrawer(page).locator(".settings-panel-reset").click();
    await expect(code).toHaveCSS("opacity", "1");
    await expect(numbers.first()).toBeVisible();
    await expect.poll(() => editor.boundingBox()).toEqual(before);
  });

  test("書くときの助けを、1 つずつ切れる (#1376)", async ({ page }) => {
    await openEditor(page);
    const suggest = page.locator("#editor .suggest-widget.visible");
    await openSettings(page);
    await (await settingControl(page, "quickSuggestions")).uncheck();
    await (await settingControl(page, "autoClose")).uncheck();
    await (await settingControl(page, "highlightOccurrences")).check();
    await settingsDrawer(page).locator(".settings-panel-close").click();

    await replaceEditorContent(page, "let tide = 1;\ncircle(tide, tide");
    await expect(page.locator("#editor .view-lines")).toHaveText(
      /circle\(tide,.tide$/
    );
    await expect(suggest).toHaveCount(0);
    // カーソルを置いた名前の、ほかの場所にも印が付く (打っている間は付けない)。
    await page.keyboard.press("ArrowLeft");
    await expect(
      page.locator("#editor :is(.wordHighlight, .wordHighlightText)")
    ).not.toHaveCount(0);
    // 切っていても、キーで呼べば出る。
    await page.keyboard.press("End");
    await page.keyboard.type(", crea");
    await page.keyboard.press("Control+Space");
    await expect(suggest).toBeVisible();
  });

  test("画面の右端に貼り付く全高の面として開く", async ({ page }) => {
    await openEditor(page);

    // 閉じている間は画面の外。見えないだけでなく、右端を触っても反応しない。
    await expect(settingsDrawer(page)).toBeHidden();

    await openSettings(page);
    // 画面の外から滑り込む面なので、着いてから測る (出てくる途中の位置は
    // 右端からはみ出している)。
    await expect(settingsDrawer(page)).toHaveCSS("transform", "none");

    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const box = await settingsDrawer(page).boundingBox();
    expect(box).not.toBeNull();
    if (viewport === null || box === null) return;

    // 歯車の直下に浮くポップオーバーではない。上端から下端まで、右端に貼り付く。
    expect(box.y).toBe(0);
    expect(box.height).toBe(viewport.height);
    expect(Math.round(box.x + box.width)).toBe(viewport.width);
  });

  test("項目の群は折りたたんであり、見出しを押すと開く", async ({ page }) => {
    await openEditor(page);
    await openSettings(page);

    // 「カーソル」は既定で折りたたんである群 (開くのはテーマだけ)。
    const group = settingsDrawer(page).locator(
      ".settings-group:has([data-setting-key='cursorStyle'])"
    );
    const heading = group.locator(".settings-group-toggle");
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(
      group.locator("[data-setting-key='cursorStyle']")
    ).toBeHidden();

    await heading.click();

    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await expect(
      group.locator("[data-setting-key='cursorStyle']")
    ).toBeVisible();
  });

  test("項目は「自分の見え方」と「新しい作品の既定」の 2 節に分かれる (#313)", async ({
    page,
  }) => {
    await openEditor(page);
    await openSettings(page);

    const sections = settingsDrawer(page).locator(".settings-section");
    await expect(sections.locator(".settings-section-title")).toHaveText([
      "自分の見え方",
      "新しい作品の既定",
    ]);
    // 見出しの階層: パネル名 h2 / 節 h3 / 群 h4。
    await expect(
      sections.first().getByRole("heading", { level: 3 })
    ).toHaveText("自分の見え方");
    await expect(
      sections.first().getByRole("heading", { level: 4, name: "テーマ" })
    ).toBeVisible();

    // 見た目の設定は 1 つ目、新しい作品の既定値は 2 つ目の節にだけある。
    const [own, defaults] = [sections.nth(0), sections.nth(1)];
    for (const key of ["editorTheme", "fontWeight", "cursorStyle"]) {
      await expect(own.locator(`[data-setting-key='${key}']`)).toHaveCount(1);
      await expect(defaults.locator(`[data-setting-key='${key}']`)).toHaveCount(
        0
      );
    }
    // 画面を見ながら変えるものは、右のパネルの「表示」だけに置く。
    await expect(own.locator("[data-setting-key='fontSize']")).toHaveCount(0);
    // ライセンスは選ばせない (すべての作品が CC BY 4.0 — ADR 0098)。
    await expect(
      page.locator("[data-setting-key='defaultLicense']")
    ).toHaveCount(0);
    for (const key of ["defaultVisibility"]) {
      await expect(own.locator(`[data-setting-key='${key}']`)).toHaveCount(0);
      // 1 項目だけの節は折りたたまない。見出しを押さずに項目が見える。
      await expect(
        defaults.locator(`[data-setting-key='${key}']`)
      ).toBeVisible();
    }
    await expect(defaults.locator(".settings-group-toggle")).toHaveCount(0);
    await expect(defaults.locator(".settings-section-note")).toContainText(
      "これから作る作品に効きます"
    );
    await expect(defaults.locator(".settings-section-note")).toContainText(
      "CC BY 4.0"
    );
  });
});

/**
 * どの項目をいつ送り、何を優先するかの組み合わせは settings-sync.test.ts が持つ。ここで見るのは、
 * 本物のセッションと API を通って 2 台目に届くことと、変えてすぐ離れても届くこと。
 */
test.describe("設定をアカウントで揃える (#1571)", () => {
  const ENDPOINT = "/api/users/me/editor-settings";

  test("1 台目で変えた文字の大きさが、別の端末のエディタにも効く", async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    const name = await useFreshViewer(page);
    useSyncedSettings(page);
    await openEditor(page);
    await login(page);
    await (await viewSlider(page, "fontSize")).fill("28");
    // 送るのを待たずに離れる。
    await page.goto("/terms");
    await expect
      .poll(async () => (await page.request.get(ENDPOINT)).json())
      .toMatchObject({ settings: { fontSize: 28 } });

    const context = await browser.newContext();
    await context.addCookies([
      { name: FAKE_LOGIN_COOKIE, value: name, url: FAKE_GITHUB_ORIGIN },
    ]);
    const other = await context.newPage();
    useSyncedSettings(other);
    await openEditor(other);
    await login(other);
    const line = other.locator("#editor .view-line").first();
    await expect(line).toHaveCSS("font-size", "28px");
    await expect(await viewSlider(other, "fontSize")).toHaveValue("28");
    await context.close();
  });

  test("提供していない環境には API が無い", async ({ page }) => {
    const api = await page.request.get(ENDPOINT, {
      headers: { "X-Test-Environment": "production" },
    });
    expect(api.status()).toBe(404);
  });
});
