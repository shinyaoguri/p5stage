/**
 * エディタ画面の骨格 (#41 の段階 1) の回帰テスト。
 *
 * 見るのは「余白を 1 か所が決めている」こと。値そのものより、**エディタと
 * 左上のホームへ戻るリンクとファイルのタブが同じ縦線に載り、トークンを動かすと一緒に
 * 動く**という関係が要る。タブはコードの欄の上端、エディタの真上に並ぶ (ADR 0099 決定 4)。
 * 各所が自前の値を持っていた頃 (エディタ 32px / タブ 12px) の姿に戻ったら赤くなる。
 *
 * CSS は実ブラウザでしか確かめられない (vitest は DOM を持たない) のでここに置く。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  closeAssets,
  openAssets,
  openEditor,
  openSettings,
  openSketchDrawer,
  openSketchInfo,
  settingControl,
} from "./helpers";

/** `--editor-padding` の実効値 (px)。 */
function editorPadding(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--editor-padding"
      )
    )
  );
}

/** 要素の左端 (ビューポート基準の px)。 */
async function leftEdge(page: Page, selector: string): Promise<number> {
  const box = await page.locator(selector).boundingBox();
  if (box === null) throw new Error(`${selector} が画面に出ていません`);
  return box.x;
}

test.describe("エディタ画面の余白", () => {
  test("エディタとホームへ戻るリンクは同じ余白から左端を決める", async ({
    page,
  }) => {
    await openEditor(page);

    const padding = await editorPadding(page);
    // 既定幅では下限 (0.5rem) より広い側が採られる。
    expect(padding).toBeGreaterThan(8);

    expect(await leftEdge(page, "#editor")).toBe(padding);
    expect(await leftEdge(page, "#home-link")).toBe(padding);
    expect(await leftEdge(page, "#file-tabs")).toBe(padding);
  });

  test("狭い画面では余白が詰まり、どれも一緒に動く", async ({ page }) => {
    await openEditor(page);
    const wide = await editorPadding(page);

    await page.setViewportSize({ width: 600, height: 800 });
    await expect.poll(() => editorPadding(page)).toBeLessThan(wide);

    // 狭い画面でも、エディタ・ホーム・タブの左端が同じ余白で揃う。
    const narrow = await editorPadding(page);
    expect(await leftEdge(page, "#editor")).toBe(narrow);
    expect(await leftEdge(page, "#home-link")).toBe(narrow);
    expect(await leftEdge(page, "#file-tabs")).toBe(narrow);
  });
});

test.describe("上端の墨の帯 (ADR 0069 決定 4)", () => {
  /** 要素の箱。描かれていなければ落とす。 */
  async function box(page: Page, selector: string) {
    const found = await page.locator(selector).boundingBox();
    if (found === null) throw new Error(`${selector} が画面に出ていません`);
    return found;
  }

  test("ホーム・実行と作品名・操作列が 1 本の帯に収まり、タブは帯の下・コードの先頭行の上に並ぶ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    const bar = page.locator(".editor-bar");
    // 3 群がどれもこの帯の中にある (別々に浮かせていた頃に戻ると外れる)。
    for (const selector of ["#home-link", "#project-bar", ".chrome"]) {
      await expect(bar.locator(selector)).toHaveCount(1);
    }
    // ファイルのタブはコードの一部なので帯の外 (ADR 0099 決定 4)。
    await expect(bar.locator("#file-tabs")).toHaveCount(0);
    // 書いていない間の地は墨 (`--bg`)。
    await expect(bar).toHaveCSS("background-color", "rgb(11, 11, 12)");
    const barBox = await box(page, ".editor-bar");
    expect(barBox.y).toBe(0);
    expect(barBox.width).toBe(1280);
    // 実行面はウィンドウ全体で、帯はその上に重なる (ADR 0097 決定 1)。エディタは帯の
    // 下から始まる (コードの先頭行がボタンの下に潜らない)。
    const stage = await box(page, "#stage");
    expect(stage).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    // タブは帯のすぐ下、エディタ (コードの先頭行) はタブの下。
    const tabs = await box(page, "#file-tabs");
    expect(Math.round(tabs.y)).toBe(Math.round(barBox.y + barBox.height));
    expect((await box(page, "#editor")).y).toBeGreaterThanOrEqual(
      tabs.y + tabs.height
    );

    // 実行と作品名は帯の中央に来る。
    const center = await box(page, "#project-bar");
    expect(Math.abs(center.x + center.width / 2 - 640)).toBeLessThanOrEqual(1);
  });

  test("狭い幅 (48rem 未満) では帯を 2 段に積み、コードの先頭行は帯に潜らない", async ({
    page,
  }) => {
    // 作品ページの帯と同じ境 (ADR 0099 決定 1)。600px より広くても 2 段になる。
    await page.setViewportSize({ width: 700, height: 800 });
    await openEditor(page);

    const firstButton = await box(
      page,
      ".chrome .toolbar-btn:visible >> nth=0"
    );
    const home = await box(page, "#home-link");
    const center = await box(page, "#project-bar");
    const barBox = await box(page, ".editor-bar");
    // 1 段目: 出口と操作列。2 段目: 実行・作品名。3 段目は無い。
    expect(Math.round(firstButton.y)).toBe(Math.round(home.y));
    expect(center.y).toBeGreaterThanOrEqual(firstButton.y + firstButton.height);
    expect(Math.round(barBox.y + barBox.height)).toBe(68);

    const tabs = await box(page, "#file-tabs");
    expect(Math.round(tabs.y)).toBe(68);
    expect((await box(page, "#editor")).y).toBeGreaterThanOrEqual(
      tabs.y + tabs.height
    );
  });

  test("実行ボタンは操作列のボタンと同じ大きさ", async ({ page }) => {
    await openEditor(page);
    const run = await box(page, "#run");
    const account = await box(page, ".chrome .toolbar-btn:visible >> nth=-1");
    expect(run.width).toBe(account.width);
    expect(run.height).toBe(account.height);
  });
});

test.describe("帯とドロワーの共通の部品 (#506)", () => {
  /**
   * 見出しの行と閉じるボタンの寸法、ドロワーの幅と地 (px)。
   *
   * 開く動き (`translateX(100%)` → `none`) の途中で読むと、端数の座標から幅を出すので
   * 320 にわずかに届かない値になる (#589)。有限の動きが終わってから 1 回で読む (#574 と同じ)。
   */
  async function drawerShape(page: Page, drawer: string) {
    const locator = page.locator(drawer);
    await expect
      .poll(() =>
        locator.evaluate((element) =>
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
    return locator.evaluate((element) => {
      const head = element.querySelector(".drawer-head");
      const close = element.querySelector(".drawer-close");
      if (head === null || close === null) throw new Error("部品がありません");
      const style = getComputedStyle(element);
      return {
        width: element.getBoundingClientRect().width,
        headHeight: head.getBoundingClientRect().height,
        closeSize: close.getBoundingClientRect().width,
        background: style.backgroundColor,
        borderLeft: style.borderLeftWidth,
      };
    });
  }

  test("設定・アセット・作品について は同じ形で、見出しの行は上端の帯と同じ高さ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    const bar = await page.locator(".editor-bar").boundingBox();
    if (bar === null) throw new Error("帯が出ていません");

    await openSettings(page);
    const settings = await drawerShape(page, "#settings-panel-body");
    await page.locator("#settings-panel-body .drawer-close").click();

    await openAssets(page);
    const assets = await drawerShape(page, "#assets-panel-body");
    await closeAssets(page);

    await openSketchInfo(page);
    const about = await drawerShape(page, "#sketch-info");

    expect(settings.headHeight).toBe(bar.height);
    expect(assets).toEqual(settings);
    expect(about).toEqual(settings);
  });

  test("作品ページの帯と「作品について」も同じ高さと形", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/@e2e-author/E2EForeignSkt001");
    const bar = await page.locator(".sketch-bar").boundingBox();
    if (bar === null) throw new Error("帯が出ていません");
    // サイトのヘッダー・エディタの帯と同じ 1 段 (`--bar-height`)。
    expect(bar.height).toBe(44);

    await openSketchDrawer(page);
    const about = await drawerShape(page, "#sketch-info");
    expect(about.headHeight).toBe(bar.height);
    expect(about.closeSize).toBe(28);
    expect(about.width).toBe(320);
  });
});

test.describe("モーション低減", () => {
  /**
   * 一括停止は `*` に当ててあるので、自前の CSS だけでなく Monaco が持ち込む
   * 規則にも効く。**それを踏める動きが今はカーソルの点滅しか無い**ので、
   * ここを代表として見る (段階 2 以降で足す動きは同じ規則の下に入る)。
   */
  test("止める規則は Monaco が持ち込むアニメーションにも届く", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page);
    await openSettings(page);
    await (await settingControl(page, "cursorBlinking")).selectOption("smooth");

    // 点滅はフォーカスがある間だけ。外れている間は Monaco が `cursor-solid` に
    // 落とすので、当てる先の規則がそもそも付かない。
    await page.locator("#editor .view-lines").click();

    const layer = page.locator("#editor .cursors-layer").first();
    await expect(layer).toHaveCSS("animation-name", "monaco-cursor-smooth");
    await expect
      .poll(() =>
        layer.evaluate((el) =>
          Number.parseFloat(getComputedStyle(el).animationDuration)
        )
      )
      .toBeLessThan(0.01);

    // 止めた結果としてカーソルが消えていないこと。`animation-fill-mode` が
    // `none` なので最終キーフレーム (opacity 0) には留まらない。
    await expect(layer).toHaveCSS("opacity", "1");
  });
});
