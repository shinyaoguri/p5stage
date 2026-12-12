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

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  closeAssets,
  login,
  openAssets,
  openEditor,
  openSettings,
  openSideDrawer,
  openEditDrawer,
  saveNewSketch,
  settingControl,
  startLive,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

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

  test("狭い画面では余白が詰まり、エディタとタブが一緒に動く。帯は端から並ぶ", async ({
    page,
  }) => {
    await openEditor(page);
    const wide = await editorPadding(page);

    await page.setViewportSize({ width: 600, height: 800 });
    await expect.poll(() => editorPadding(page)).toBeLessThan(wide);

    // 狭い画面でも、エディタとタブの左端が同じ余白で揃う。帯は左右の余白を無くし、
    // 40px 角のボタンを画面の端から並べる (作品ページの帯と同じ — ADR 0110 決定 5)。
    const narrow = await editorPadding(page);
    expect(await leftEdge(page, "#editor")).toBe(narrow);
    expect(await leftEdge(page, "#file-tabs")).toBe(narrow);
    expect(await leftEdge(page, "#home-link")).toBe(0);
  });
});

test.describe("上端の墨の帯 (ADR 0069 決定 4)", () => {
  /** 要素の箱。描かれていなければ落とす。 */
  async function box(page: Page, selector: string) {
    const found = await page.locator(selector).boundingBox();
    if (found === null) throw new Error(`${selector} が画面に出ていません`);
    return found;
  }

  test("左に出口・ファイル・名前・実行・保存、右に共通の操作が 1 本の帯に収まり、タブは帯の下・コードの先頭行の上に並ぶ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    const bar = page.locator(".editor-bar");
    // 2 群がどれもこの帯の中にある (別々に浮かせていた頃に戻ると外れる — ADR 0110 決定 1)。
    const start = bar.locator(".editor-bar-start");
    for (const selector of [
      "#home-link",
      "#file-menu-toggle",
      "#project-name",
      "#run",
      "#save",
    ]) {
      await expect(start.locator(selector)).toHaveCount(1);
    }
    await expect(bar.locator(".chrome")).toHaveCount(1);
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

    // 左は「ファイル・名前・実行・保存」の順 (ADR 0110 決定 5)。
    const order = await Promise.all(
      ["#file-menu-toggle", "#project-name", "#run", "#save"].map(
        async (selector) => (await box(page, selector)).x
      )
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("狭い幅 (48rem 未満) でも帯は 1 段で、名前は左下の札に下り、コードの先頭行は帯に潜らない", async ({
    page,
  }) => {
    // 作品ページの帯と同じ境 (ADR 0110 決定 5)。600px より広くても狭い幅の並びになる。
    await page.setViewportSize({ width: 700, height: 800 });
    await openEditor(page);

    const barBox = await box(page, ".editor-bar");
    expect(barBox.height).toBe(44);
    // 帯のボタンはどれも 1 段目にある。
    const buttons = page.locator(".editor-bar .toolbar-btn:visible");
    for (const button of await buttons.all()) {
      const found = await button.boundingBox();
      expect(found?.y ?? 0).toBeLessThan(44);
    }
    // 名前は帯ではなく作品の左下。
    const name = await box(page, "#project-name");
    expect(name.y).toBeGreaterThan(800 / 2);

    const tabs = await box(page, "#file-tabs");
    expect(Math.round(tabs.y)).toBe(44);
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

  test("設定・アセット・作品情報の編集 は同じ形で、見出しの行は上端の帯と同じ高さ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // 編集のドロワーは保存した作品でだけ開く。
    await login(page);
    await saveNewSketch(page, "E2E ドロワーの形", "unlisted");
    const bar = await page.locator(".editor-bar").boundingBox();
    if (bar === null) throw new Error("帯が出ていません");

    await openSettings(page);
    const settings = await drawerShape(page, "#settings-panel-body");
    await page.locator("#settings-panel-body .drawer-close").click();

    await openAssets(page);
    const assets = await drawerShape(page, "#assets-panel-body");
    await closeAssets(page);

    await openEditDrawer(page);
    const edit = await drawerShape(page, "#sketch-edit");

    expect(settings.headHeight).toBe(bar.height);
    expect(assets).toEqual(settings);
    expect(edit).toEqual(settings);
  });

  test("作品ページの帯と「履歴」「関連作品」のドロワーも同じ高さと形", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/@e2e-author/E2EForeignSkt001");
    const bar = await page.locator(".sketch-bar").boundingBox();
    if (bar === null) throw new Error("帯が出ていません");
    // サイトのヘッダー・エディタの帯と同じ 1 段 (`--bar-height`)。
    expect(bar.height).toBe(44);

    const drawer = await openSideDrawer(page, "related");
    const shape = await drawerShape(page, "#sketch-related");
    expect(shape.headHeight).toBe(bar.height);
    expect(shape.closeSize).toBe(28);
    expect(shape.width).toBe(320);
    await expect(drawer).toBeVisible();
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

/**
 * 320px 幅の保存済みの作品 (#671)。1 段目に出口 (「‹ 作品ページへ」) と操作列が並ぶ。
 * 保存済みの作品では操作列にライブの印が加わり、閲覧者が居れば人数も添わる。
 * 操作列が段に入り切らないと、出口が自分の列からはみ出して操作列の上に重なり、
 * 見えている位置を押しても意図した操作にならなかった。
 */
test.describe("狭い幅の帯 (#671 → ADR 0110 決定 5)", () => {
  /** 出口と操作列の境目・はみ出し・押した先を測る。 */
  async function measureFirstRow(page: Page) {
    return page.evaluate(() => {
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const exit = document.querySelector("#sketch-page-exit");
      const save = document.querySelector("#save");
      if (exit === null || save === null) throw new Error("部品がありません");
      const controls = [
        ...document.querySelectorAll(
          ".chrome button, .chrome a, .chrome [role='status']"
        ),
      ].filter(visible);
      const exitRect = exit.getBoundingClientRect();
      const saveRect = save.getBoundingClientRect();
      const hit = (rect: DOMRect) =>
        document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
      return {
        exitRight: exitRect.right,
        controlsLeft: Math.min(
          ...controls.map((element) => element.getBoundingClientRect().left)
        ),
        controlsRight: Math.max(
          ...controls.map((element) => element.getBoundingClientRect().right)
        ),
        viewport: window.innerWidth,
        exitHit: hit(exitRect)?.closest("#sketch-page-exit") !== null,
        saveHit: hit(saveRect)?.closest("#save") !== null,
      };
    });
  }

  async function expectSeparated(page: Page) {
    const row = await measureFirstRow(page);
    // 出口の右端は操作列の左端より手前。操作列は画面の右端からはみ出さない。
    expect(row.exitRight).toBeLessThanOrEqual(row.controlsLeft);
    expect(row.controlsRight).toBeLessThanOrEqual(row.viewport);
    // 見えている位置を押すと、それぞれの操作になる。
    expect(row.exitHit).toBe(true);
    expect(row.saveHit).toBe(true);
  }

  test("出口と保存は重ならず、閲覧者数が添わっても重ならない", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, "e2e-狭い幅の帯", "public");
    await expect(page.locator("#sketch-page-exit")).toBeVisible();
    // ライブの印が出ると操作列が伸びる。始めてから狭める (#691 / ADR 0108 — 保存しただけ
    // では始まらない)。
    await startLive(page);

    await page.setViewportSize({ width: 320, height: 568 });
    // 印が出てから測る。
    const live = page.locator("#broadcast-status");
    await expect(live).toBeVisible();
    await expectSeparated(page);

    // 閲覧者が作品ページを開くと、ライブの印に人数が添わって操作列が伸びる。
    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const sketchPage = await viewer.newPage();
      await sketchPage.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(live).toHaveAttribute("data-viewers", "1");
      await expect(live.locator(".broadcast-viewers")).toBeVisible();
      await expectSeparated(page);
    } finally {
      await viewer.close();
    }
  });

  test("出口の文字は広い幅でだけ見せ、狭い幅では「‹」だけになる。名前は変わらない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    await saveNewSketch(page, "e2e-広い幅の帯", "public");
    const exit = page.locator("#sketch-page-exit");
    for (const width of [390, 700, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(exit).toHaveAccessibleName(/作品ページへ/);
      const exitWidth = await exit.evaluate(
        (element) => element.getBoundingClientRect().width
      );
      if (width < 768) {
        // 狭い幅は左の群のボタンと同じ 32px 幅 (ADR 0110 決定 5)。
        expect(exitWidth, `${width}px の出口の幅`).toBe(32);
      } else {
        // 文字が見えている (読み上げ専用に畳まれていない)。
        expect(exitWidth, `${width}px の出口の幅`).toBeGreaterThan(80);
      }
    }
  });
});
