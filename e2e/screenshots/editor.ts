/** 画面の証跡: エディタ (入力・出力・資料・設定・知らせ)。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect } from "@playwright/test";

import { FAKE_LOGIN_COOKIE, FAKE_PUSH_VIEWERS } from "../fake-github/viewer";
import {
  addFile,
  answerConfirm,
  confirmDialog,
  draftIndicator,
  expectGeneration,
  fileTab,
  login,
  openAccountMenu,
  openEditor,
  openFile,
  openSettings,
  openSettingsFile,
  openInfoPanel,
  openInspector,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  setProjectName,
  settingControl,
  startFreshSketch,
  startLive,
  toasts,
  typeIntoEditor,
  useFreshViewer,
  useSyncedSettings,
} from "../helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "../origins";
import {
  README_SAMPLE,
  captureFor,
  SEED_AUTHOR,
  FOREIGN_SKETCH,
  MOTION_VIEWPORT,
  settle,
  type ShotArea,
} from "./capture";
import { test } from "./steady";
import { setTheme } from "../theme";

const SHOTS = [
  { file: "editor-reference.png", caption: "編集中の p5.js 資料と出力 #993" },
  {
    file: "editor-reference-mobile.png",
    caption: "390px での固定した資料とエラー #993",
  },
  {
    file: "editor-reference-motion.webp",
    caption: "関数の検索、固定、入力と設定への復帰 #993",
  },
  {
    file: "editor-output.png",
    caption: "作品に重ねたログの文字（390px） #1293",
  },
  {
    file: "editor-find.png",
    caption: "パネルを開いたままの検索欄 #1295",
  },
  { file: "editor-error.png", caption: "エラーの起きた行と場所 #1294" },
  {
    file: "text-on-art.png",
    caption: "黒・白・灰色・黄色の上のコードとログ #1276",
  },
  {
    file: "editor-top-art.png",
    caption: "パネルを閉じた画面の上端と作品名 #1274",
  },
  { file: "text-on-fine-art.png", caption: "細かい格子の上のコード #1276" },
  {
    file: "editor-output-motion.webp",
    caption: "エラー後の出力、履歴を開いて消去 #992",
  },
  { file: "editor.png", caption: "エディタと右のパネル (1280)" },
  { file: "inspector-work.png", caption: "右のパネルの「作品」 #1275" },
  { file: "inspector-view.png", caption: "右のパネルの「表示」(明) #1275" },
  {
    file: "inspector-shortcuts.png",
    caption: "「表示」から開いたショートカットの一覧 #1297",
  },
  { file: "inspector-assets.png", caption: "右のパネルの「アセット」 #1275" },
  {
    file: "inspector-reference.png",
    caption: "右のパネルの「資料」(明) #1275",
  },
  {
    file: "inspector-readme.png",
    caption:
      "右のパネルの「解説」。README.md を読む側の見た目で出す (ADR 1403)",
  },
  {
    file: "quiet-reference.png",
    caption: "編集面の道具（打鍵中も資料本文と例を残す） #991",
  },
  {
    file: "quiet-reference-narrow.png",
    caption: "編集面の道具（390px、明るい配色） #991",
  },
  {
    file: "inspector-motion.webp",
    caption: "右のパネルのタブの切り替え、開閉とメニューからの復帰 #1275",
  },
  {
    file: "editor-top.png",
    caption:
      "上端のロゴ・実行と停止・作品名・プロフィールと、その下のファイルタブ (ADR 0123)",
  },
  {
    file: "editor-bar-quiet.png",
    caption:
      "書いている間の上端の帯 — エディタに打つと帯の地が透け、中身だけが薄く残る (#622 / ADR 0097)。帯に乗せる・押す・キーボードで帯に入ると戻る",
  },
  {
    file: "editor-bar-quiet-motion.webp",
    caption:
      "書いている間の上端の帯 (動き) — 打つと地が透け、作品の上でポインタを動かしても透けたまま、帯に乗せると戻る (録画にマウスのカーソルは映らない)",
  },
  {
    file: "editor-top-narrow.png",
    caption: "エディタ (375) ではインスペクタを下に置く",
  },
  {
    file: "editor-top-narrow-saved.png",
    caption: "エディタ (320) でライブ中の印と版を表示",
  },
  {
    file: "account-menu.png",
    caption:
      "エディタ — 右端のメニュー (サイトの道・テーマ・アカウント。作品ページと同じ部品 — ADR 0099 決定 5)",
  },
  {
    file: "account-menu-landscape.png",
    caption:
      "エディタ — 右端のメニュー (844×390 の横向き・ログイン中。器は表示領域の下端までで、内側を下までスクロールした所 — 設定・ログアウトに届く #672)",
  },
  { file: "settings.png", caption: "設定ドロワー" },
  {
    file: "settings-custom.png",
    caption:
      "細かい設定を変えたエディタ (行番号・余白・括弧の色分け・折りたたみ・折り返し) #1376",
  },
  {
    file: "settings-file-view.png",
    caption:
      "このスケッチだけ文字を大きくした所。変えた項目が editor.json に書かれる #1585",
  },
  {
    file: "settings-file-panel.png",
    caption: "項目ごとに、値をどこで決めたかを見せる設定のパネル #1585",
  },
  {
    file: "settings-file-monaco.png",
    caption:
      "パネルに無い設定も VS Code と同じ名前で書ける。ミニマップを出した所 #1585",
  },
  {
    file: "settings-file-ask.png",
    caption:
      "人の backstage を派生して初めて開いた所。設定を替えるかを 1 度だけ尋ねる #1585",
  },
  {
    file: "backstage-new.png",
    caption: "初めて作る backstage。書いた CSS がそのままエディタに効く #491",
  },
  {
    file: "backstage-all.png",
    caption:
      "backstage を開いた所。すべてのスケッチに効くことを「作品」に出す #491",
  },
  {
    file: "backstage-other.png",
    caption:
      "別の作品にも効く。スクリプトはこの端末でまだ動いていないと知らせる #491",
  },
  {
    file: "backstage-confirm.png",
    caption: "中身を見て、この端末で動かすかを答える #491",
  },
  {
    file: "backstage-override.png",
    caption: "作品に editor.css を足すと、その作品ではそちらが優先される #491",
  },
  {
    file: "backstage-other-narrow.png",
    caption: "同じ知らせ (375) #491",
  },
  {
    file: "backstage-safe.png",
    caption: "セーフモード (editor.css と editor.js を当てない) #491",
  },
  {
    file: "editor-font.png",
    caption:
      "書体を一覧から選んだエディタ (JetBrains Mono。日本語は M PLUS 1 Code) #1377",
  },
  {
    file: "settings-narrow.png",
    caption:
      "設定ドロワー (375 — 下までスクロール: 「自分の見え方」と「新しい作品の既定」の 2 節に分ける #313)",
  },
  {
    file: "interact.png",
    caption: "操作モード (エディタを薄くしてスケッチを触る)",
  },
  {
    file: "split.png",
    caption: "分割表示 (左にエディタ・右にスケッチ — ⌘/Ctrl + Shift + \\)",
  },
  { file: "split-narrow.png", caption: "分割表示 (390 — 上下に積む)" },
  {
    file: "fork-dialog-license.png",
    caption:
      "派生の作成 — 作品名と公開範囲を選び、保存先とライセンスを確認する (#975)",
  },
  {
    file: "fork-visibility-motion.webp",
    caption:
      "派生の作成 (390) — 限定公開の作品から公開を選んだときだけ注意を出す (#975)",
  },
  {
    file: "stalled-banner.png",
    caption: "エディタ — 作品が無限ループで止まらなくなったことの帯 (#586)",
  },
  {
    file: "stalled-banner-narrow-light.png",
    caption: "同じ帯 (375・ライト)",
  },
  {
    file: "other-tab-banner.png",
    caption: "エディタ — 同じ作品を別のタブでも開いていることの帯 (#737)",
  },
  {
    file: "other-tab-banner-narrow-light.png",
    caption: "別のタブの帯 (375・ライト)",
  },
  {
    file: "sync-stopped-banner.png",
    caption: "エディタ — Gist への同期が止まっていることの帯 (#1219)",
  },
  {
    file: "sync-resolve.png",
    caption:
      "Gist への同期を再開する画面 — 両側で変わったファイルごとに残すほうを選ぶ (#1219)",
  },
  {
    file: "sync-resolve-narrow-light.png",
    caption: "同じ画面 (375・ライト。片側だけの変更を開いた所)",
  },
  {
    file: "draft-restored-discard.png",
    caption:
      "エディタ — 保存前の下書きを戻した知らせに「捨てて新しく始める」を添える (ADR 0115 #751)",
  },
  {
    file: "unsaved-info-discard.png",
    caption:
      "エディタ — 保存前の「情報」の「この下書きを捨てる」(ADR 0115 #751)",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("資料の検索と固定 @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      // 既定の動く作品を保ち、先頭に出力を追加する。
      await page.locator("#editor .view-lines").click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.insertText(
        'console.error("ReferenceError: angle is not defined"); console.log("frame 1");\n'
      );
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.locator(".console-line-message").last()).toHaveText(
        "frame 1"
      );
      const input = await page.evaluateHandle(
        () => document.activeElement as HTMLElement
      );
      const from = (Date.now() - startedAt) / 1000;
      await openInspector(page, "reference");
      const reference = page.locator("#reference");
      await reference.getByRole("button", { name: /^数学/ }).click();
      await page.waitForTimeout(500);
      await reference
        .getByRole("button", { name: "lerp", exact: true })
        .click();
      await expect(page.locator("#reference-description pre")).not.toHaveCount(
        0
      );
      await page.waitForTimeout(500);
      await page.locator("#reference-pin").click();
      await page.waitForTimeout(550);
      await input.evaluate((el) => el.focus());
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(900);
      await page.screenshot({ path: shotPath("editor-reference.png") });
      await page.locator("#inspect-tab-work").click();
      await page.waitForTimeout(650);
      await saveMotion(page, testInfo, {
        file: "editor-reference-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("狭幅で固定した資料 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, "light");
    await openEditor(page);
    await page.locator("#inspect-close").click();
    await replaceEditorContent(
      page,
      'console.error("ReferenceError: angle is not defined");\nconsole.log("frame 240");'
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(".console-line-message").last()).toHaveText(
      "frame 240"
    );
    await openInspector(page, "reference");
    await page.locator("#reference-query").fill("circle");
    await page.locator("#reference-query").press("Enter");
    await expect(page.locator("#reference-summary")).toContainText(
      "Draws a circle"
    );
    await page.locator("#reference-pin").click();
    await settle(page);
    await page.screenshot({ path: shotPath("editor-reference-mobile.png") });
  });

  test("右下の出力 @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await replaceEditorContent(
        page,
        'console.error("ReferenceError: angle is not defined");\nfor(let i=1; i<=240; i++) console.log("frame", i);'
      );
      const from = (Date.now() - startedAt) / 1000;
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.locator(".console-line-message").last()).toHaveText(
        "frame 240"
      );
      await page.waitForTimeout(900);
      await page.locator(".console-line-message").last().hover();
      await page.waitForTimeout(850);
      await page.locator(".console-history").press("Home");
      await page.waitForTimeout(1000);
      await page.locator(".console-panel-clear").click();
      await page.waitForTimeout(600);
      await saveMotion(page, testInfo, {
        file: "editor-output-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("狭幅の出力 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page);
    await replaceEditorContent(
      page,
      'console.error("ReferenceError: angle is not defined");\nconsole.log("frame 240");'
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(".console-line-message").last()).toHaveText(
      "frame 240"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("editor-output.png") });
  });

  test("エラーの起きた行 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditor(page);
    await replaceEditorContent(
      page,
      "function setup() { //\n  createCanvas(windowWidth, windowHeight);\n}\n\nfunction draw() { //\n  background(24, 40, 72);\n  circle(mouseX, mouseY, radiuss);\n}"
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(
      page.locator(".console-pinned .console-error-location")
    ).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("editor-error.png") });
  });

  for (const [file, draw] of [
    [
      "text-on-art.png",
      "background(0);noStroke();fill(255);rect(width*0.2,0,width,height);fill(128);rect(0,height*0.35,width,60);fill(255,210,0);rect(0,height*0.5,width,60)",
    ],
    [
      "editor-top-art.png",
      "background(40,60,200);noStroke();fill(255,240,200);circle(width*0.75,0,700);fill(255,90,60);circle(0,0,260)",
    ],
    [
      "text-on-fine-art.png",
      "background(255);for(let i=0;i<width;i+=6){line(i,0,i,height);line(0,i,width,i)}",
    ],
  ] as const) {
    test(`作品に重ねた文字の色 ${file} @shots`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await openEditor(page);
      await replaceEditorContent(
        page,
        `function setup(){createCanvas(windowWidth,windowHeight);${draw}}\nconsole.log("frame", 42);\n${Array.from(
          { length: 14 },
          (_, i) =>
            `const step${i} = (t) => t * ${i} + "px"; // なめらかに寄せる`
        ).join("\n")}`
      );
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.locator("#inspect-close").click();
      await expect(
        page.locator("#console .console-line").last()
      ).toHaveAttribute("data-ink");
      await settle(page);
      await page.screenshot({ path: shotPath(file) });
    });
  }

  test("パネルを開いたままの検索欄 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditor(page);
    await page.locator("#editor .view-lines").click();
    await page.keyboard.press("ControlOrMeta+f");
    await page.keyboard.type("width");
    await expect(page.locator(".find-widget .matchesCount")).toContainText("/");
    await page.locator(".find-widget .button.toggle").click();
    await settle(page);
    await page.screenshot({ path: shotPath("editor-find.png") });
  });

  test("右のパネルの 5 つのタブ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openEditor(page);
    await login(page);
    await replaceEditorContent(
      page,
      `function setup(){createCanvas(windowWidth,windowHeight);noStroke();for(let y=0;y<height;y+=8)for(let x=0;x<width;x+=8){fill((x*255)/width,(y*255)/height,(x+y)%16?60:220);rect(x,y,8)}}`
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await saveNewSketch(page, "潮目の観測", "unlisted");
    for (const [tab, scheme] of [
      ["work", "dark"],
      ["view", "light"],
      ["assets", "dark"],
      ["reference", "light"],
      ["readme", "dark"],
    ] as const) {
      await setTheme(page, scheme);
      await openInspector(page, tab);
      if (tab === "reference")
        await expect(
          page.locator("#reference-browse .menu-item").first()
        ).toBeVisible();
      if (tab === "readme") {
        await page.locator("#readme-start").click();
        await replaceEditorContent(page, README_SAMPLE);
        await expect(page.locator("#readme-body .md-code")).toBeVisible();
      }
      await page.locator("#inspect-close").focus();
      await settle(page);
      await page.screenshot({ path: shotPath(`inspector-${tab}.png`) });
      if (tab === "view") {
        await page.locator("#shortcuts-open").click();
        await expect(page.locator("#shortcuts")).toBeVisible();
        await page.screenshot({ path: shotPath("inspector-shortcuts.png") });
      }
    }
  });

  test("打鍵中の資料 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#editor-tools-h");
    const desk = page.locator("#editor-tools-specimen");
    await desk.locator("textarea").press("ArrowDown");
    await expect(desk).toHaveAttribute("data-bar-quiet", "true");
    await settle(page);
    await desk.screenshot({ path: shotPath("quiet-reference.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, "light");
    await settle(page);
    await desk.screenshot({ path: shotPath("quiet-reference-narrow.png") });
  });

  test("エディタまわり @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // 何もしない画面より、ファイルが増えて名前が付いた画面の方が実態に近い。
    await addFile(page, "helper.js");
    await fileTab(page, "sketch.js").click();
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await settle(page);
    await page.screenshot({ path: shotPath("editor.png") });

    // 上端の帯 (ロゴ・実行・作品名・プロフィール) と、その下のファイルのタブ。**意匠の差は
    // ここに出る**が、1280 幅のままでは 2px の違いが読めないので切り出す。
    await page.screenshot({
      path: shotPath("editor-top.png"),
      clip: { x: 0, y: 0, width: 1280, height: 76 },
    });

    // 書いている間は上端の操作が薄くなる (#622 / ADR 0097 決定 2)。打った直後の画面全体。
    await page.locator("#editor .view-lines").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" // e2e");
    await expect(page.locator(".editor-bar .chrome")).toHaveCSS(
      "opacity",
      "0.19"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("editor-bar-quiet.png") });
    await page.mouse.move(640, 20);
    await expect(page.locator(".editor-bar .chrome")).toHaveCSS("opacity", "1");

    // 保存前の「情報」には、保存の案内と一緒に下書きを捨てる操作が並ぶ (ADR 0115 決定 4)。
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("unsaved-info-discard.png") });
    await page.keyboard.press("Escape");

    await openAccountMenu(page);
    await settle(page);
    await page.screenshot({ path: shotPath("account-menu.png") });

    await openSettings(page);
    await settle(page);
    await page.screenshot({ path: shotPath("settings.png") });
  });

  test("派生の作成 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);

    // 他人の作品 (種) の派生のダイアログ。CC BY 4.0 になることを言う。
    await page.goto(`/@${SEED_AUTHOR}/${FOREIGN_SKETCH}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();
    await page.locator("#sketch-fork-button").click();
    await expect(page.locator("#fork-license-note")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("fork-dialog-license.png") });
  });

  test("派生の作成 (動き) @shots", async ({ browser }, testInfo) => {
    const size = { width: 390, height: 844 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: testInfo.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await login(page);
      await page.goto(`/@${SEED_AUTHOR}/E2EForeignUnl001`);
      await page.locator("#sketch-fork-button").click();
      const dialog = page.locator("#fork-dialog");
      await expect(dialog).toBeVisible();
      await settle(page);
      const from = (Date.now() - startedAt) / 1000;
      await page.waitForTimeout(700);
      await dialog.getByRole("textbox").fill("星の軌道");
      await dialog.getByRole("radio", { name: "公開", exact: true }).check();
      await page.waitForTimeout(1800);
      await dialog.getByRole("radio", { name: "限定公開" }).check();
      await page.waitForTimeout(900);
      await saveMotion(page, testInfo, {
        file: "fork-visibility-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
    } finally {
      await context.close();
    }
  });

  test("下書きの復元の知らせ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await typeIntoEditor(page, "// 書きかけ");
    await expect(draftIndicator(page)).toBeVisible();

    // 保存前の新規の書きかけを戻すと、捨てて新しく始める道を添える (ADR 0115 決定 4)。
    await page.reload();
    await expect(page.locator("#draft-restored-discard")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("draft-restored-discard.png") });
  });

  test("作品が止まらなくなった知らせ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // 固まった iframe を含む画面は、描画が揃うのを待って撮れない。出る条件は
    // cross-origin.spec.ts が見るので、ここでは帯だけを出して姿を撮る。
    await page.locator("#stalled-banner").evaluate((banner: HTMLElement) => {
      banner.hidden = false;
    });
    await settle(page);
    await page.screenshot({ path: shotPath("stalled-banner.png") });

    await setTheme(page, "light");
    await page.setViewportSize({ width: 375, height: 800 });
    await settle(page);
    await page.screenshot({
      path: shotPath("stalled-banner-narrow-light.png"),
    });
  });

  test("別のタブでも開いている知らせ @shots", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-z2w", "unlisted");
    const other = await context.newPage();
    await other.goto(`/edit?sketch=${id}`);
    await page.bringToFront();
    await expect(page.locator("#other-tab-banner")).toBeVisible();
    // 帯に重なる、保存の知らせが消えるのを待つ。
    await expect(toasts(page, "success")).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: shotPath("other-tab-banner.png") });

    await setTheme(page, "light");
    await page.setViewportSize({ width: 375, height: 800 });
    await settle(page);
    await page.screenshot({
      path: shotPath("other-tab-banner-narrow-light.png"),
    });
    await other.close();
  });

  test("止まった Gist の同期を再開する @shots", async ({ page }) => {
    test.slow();
    const viewer = FAKE_PUSH_VIEWERS[test.info().parallelIndex];
    if (viewer === undefined) {
      throw new Error("並列の枠に割り当てる push の利用者がいません");
    }
    await openEditor(page);
    await page.context().addCookies([
      {
        name: FAKE_LOGIN_COOKIE,
        value: viewer.login,
        url: FAKE_GITHUB_ORIGIN,
      },
    ]);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-z2w", "unlisted");
    const opened = await page.request.get(`/api/sketches/${id}/files`);
    const { gist, files } = (await opened.json()) as {
      gist: { id: string };
      files: Record<string, string>;
    };
    const sketch = (size: number) =>
      `function setup() {\n  createCanvas(400, 400);\n}\n\nfunction draw() {\n  background(20);\n  circle(200, 200, ${size});\n}\n`;
    // 同期は 2 回目の保存で始まる。届いてから、GitHub の側で編集する。
    await openFile(page, "sketch.js");
    await replaceEditorContent(page, sketch(160));
    await saveAgain(page);
    await expect
      .poll(
        async () => {
          const response = await page.request.get(`/api/sketches/${id}/sync`);
          const { sync } = (await response.json()) as {
            sync: { pending: number } | null;
          };
          return sync?.pending;
        },
        { timeout: 15_000 }
      )
      .toBe(0);
    // エディタが字下げを足すので、保存された中身から 1 行だけ変える。
    const saved = await page.request.get(`/api/sketches/${id}/files`);
    const code = ((await saved.json()) as { files: Record<string, string> })
      .files["sketch.js"];
    const edited = await page.request.patch(
      `${FAKE_GITHUB_ORIGIN}/gists/${gist.id}`,
      {
        headers: { Authorization: "Basic e2e" },
        data: {
          files: {
            "sketch.js": { content: (code ?? "").replace("160", "240") },
            "style.css": {
              content: `${files["style.css"] ?? ""}\ncanvas {\n  outline: 1px solid;\n}\n`,
            },
          },
        },
      }
    );
    expect(edited.status()).toBe(200);
    await replaceEditorContent(page, sketch(80));
    await saveAgain(page);
    await expect(page.locator("#sync-stopped-banner")).toBeVisible({
      timeout: 55_000,
    });
    await expect(toasts(page, "success")).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: shotPath("sync-stopped-banner.png") });

    await page.locator("#sync-resolve").click();
    await expect(page.locator("[data-sync-page]")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: shotPath("sync-resolve.png"),
      fullPage: true,
    });

    await setTheme(page, "light");
    await page.setViewportSize({ width: 375, height: 800 });
    await page.locator("#sync-presets summary").click();
    // ヘッダーは画面の上端に貼り付くので、巻き取ったまま全体を撮ると途中に写る。
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page.screenshot({
      path: shotPath("sync-resolve-narrow-light.png"),
      fullPage: true,
    });
  });

  test("エディタの上端 (320・保存済み) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    // ライブの印まで並んだ姿を撮る (保存しただけでは始まらない — ADR 0108)。
    await startLive(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.locator("#broadcast-status")).toBeVisible();
    await page.locator("#broadcast-status").scrollIntoViewIfNeeded();
    await settle(page);
    // 保存の版とライブの印を一緒に撮る。
    await page.screenshot({ path: shotPath("editor-top-narrow-saved.png") });
  });

  test("エディタの上端 (狭い画面) @shots", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openEditor(page);
    await addFile(page, "helper.js");
    await fileTab(page, "sketch.js").click();
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await settle(page);
    // 下部のインスペクタまで画面全体を撮る。
    await page.screenshot({ path: shotPath("editor-top-narrow.png") });
  });

  test("右端のメニュー (横向き) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await openAccountMenu(page);
    // 器の内側を下端までスクロールし、設定とログアウトが見える所を撮る (#672)。
    await page
      .locator("#account-menu")
      .evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await settle(page);
    await page.screenshot({ path: shotPath("account-menu-landscape.png") });
  });

  test("細かい設定を変えたエディタ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await openInspector(page, "view");
    await page.locator("#more-settings").click();
    await (await settingControl(page, "lineNumbers")).selectOption("relative");
    await (await settingControl(page, "edgePadding")).fill("48");
    await (await settingControl(page, "wordWrap")).selectOption("bounded");
    await (await settingControl(page, "bracketColors")).check();
    await (await settingControl(page, "folding")).check();
    await settle(page);
    await page.screenshot({ path: shotPath("settings-custom.png") });
  });

  test("設定のパネルと editor.json @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await openInspector(page, "view");
    await page.locator('[data-param="fontSize"]').fill("18");
    const scope = page.locator("#view-settings .setting-scope");
    await scope.getByRole("button", { name: "このスケッチ" }).click();
    await page.locator('[data-param="fontSize"]').fill("28");
    await openFile(page, "editor.json");
    await openInspector(page, "view");
    await settle(page);
    await page.screenshot({ path: shotPath("settings-file-view.png") });

    await page.locator("#more-settings").click();
    await (await settingControl(page, "folding")).check();
    await (await settingControl(page, "cursorWidth")).fill("6");
    await settle(page);
    await page.screenshot({ path: shotPath("settings-file-panel.png") });

    await page.locator(".settings-panel-close").click();
    await openFile(page, "editor.json");
    // 字下げはエディタが付ける。
    await replaceEditorContent(
      page,
      '{\n"fontSize": 18,\n// VS Code と同じ名前\n"editor.minimap.enabled": true,\n"editor.rulers": [48],\n'
    );
    await page.keyboard.type('"editor.cursor');
    await expect(
      page.locator("#editor .suggest-widget .monaco-list-row").first()
    ).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("settings-file-monaco.png") });
  });

  test("設定を替えるかの問い @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await useFreshViewer(page);
    useSyncedSettings(page);
    await openEditor(page);
    await login(page);
    await openSettingsFile(page, "editor.json");
    await expectGeneration(page, 1);
    await replaceEditorContent(
      page,
      '{ "fontSize": 22, "bracketColors": true, "lineNumbers": "off" }'
    );
    const id = await saveNewSketch(page, "backstage", "unlisted");
    const settings = "/api/users/me/editor-settings";
    await expect
      .poll(async () => (await page.request.get(settings)).text())
      .toContain(id);
    // まだつないでいない作品にする。人の backstage を派生した直後と同じ形になる。
    await page.request.patch(settings, {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        backstage: null,
        fontSize: null,
        bracketColors: null,
        lineNumbers: null,
      },
    });
    await page.goto(`/edit?sketch=${id}`);
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("settings-file-ask.png") });
  });

  test("backstage @shots", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await useFreshViewer(page);
    await openEditor(page);
    await login(page);
    await openSettingsFile(page, "editor.css");
    await expectGeneration(page, 1);
    await openInspector(page, "work");
    await replaceEditorContent(
      page,
      "/* 自分だけの見た目 */\n#editor .view-line {\n  text-shadow: 0 0 14px #ff78a0;\n}\n.file-tab {\n  letter-spacing: 0.15em;\n}"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-new.png") });

    await openFile(page, "editor.js");
    await replaceEditorContent(
      page,
      '// 打った数を隅に出す\nconst count = document.createElement("output");\ncount.style = "position:fixed;left:16px;bottom:16px;font-size:28px;color:#ff78a0";\ndocument.body.append(count);\nlet n = 0;\naddEventListener("keydown", () => (count.textContent = ++n));\ncount.textContent = n;'
    );
    await saveNewSketch(page, "backstage", "unlisted");
    await openInspector(page, "work");
    await expect(page.locator("#backstage-state")).not.toBeEmpty();
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-all.png") });

    await startFreshSketch(page);
    await expect(page.locator("#backstage-banner")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-other.png") });
    await page.setViewportSize({ width: 375, height: 800 });
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-other-narrow.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("#backstage-review").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-confirm.png") });
    await answerConfirm(page, "動かさない");

    await addFile(page, "editor.css");
    await replaceEditorContent(
      page,
      "/* この作品だけ青く */\n#editor .view-line {\n  text-shadow: 0 0 14px #50b4ff;\n}"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-override.png") });

    await openAccountMenu(page);
    await page.locator("#safe-mode").click();
    await expect(page.locator("#safe-mode-banner")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("backstage-safe.png") });
  });

  test("書体を選んだエディタ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await replaceEditorContent(
      page,
      "// 潮の満ち引き\nfunction draw() {\nbackground(20);\ncircle(mouseX, mouseY, 0.8);"
    );
    await openInspector(page, "view");
    await page
      .locator("#inspect-font")
      .selectOption({ label: "JetBrains Mono" });
    await settle(page);
    await page.screenshot({ path: shotPath("editor-font.png") });
  });

  test("設定ドロワー (狭い画面) @shots", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openEditor(page);
    await openSettings(page);
    // 2 つ目の節 (新しい作品の既定) が見えるところまで、項目のパネルを下へスクロールする (#313)。
    await page
      .locator(".settings-panel-content")
      .evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await settle(page);
    await page.screenshot({ path: shotPath("settings-narrow.png") });
  });

  test("操作モード @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await openInspector(page, "view");
    await page.locator("#view-art").click();
    await expect(page.locator("html")).toHaveAttribute("data-interact", "true");
    await settle(page);
    await page.screenshot({ path: shotPath("interact.png") });
  });

  test("分割表示 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(page.locator("#split-divider")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("split.png") });

    // 設定は残るので、狭めればそのまま積んだ形になる。
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#split-divider")).toBeHidden();
    await settle(page);
    await page.screenshot({ path: shotPath("split-narrow.png") });
  });

  test("インスペクタとメニュー (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await settle(page);
      const from = (Date.now() - startedAt) / 1000;
      await page.waitForTimeout(700);
      await page.locator("#inspect-tab-view").click();
      await page.waitForTimeout(750);
      await page.locator('[data-param="fontSize"]').press("ArrowRight");
      for (const id of [
        "inspect-tab-assets",
        "inspect-tab-work",
        "inspect-close",
        "inspect-open",
        "account-menu-toggle",
      ]) {
        await page.waitForTimeout(750);
        await page.locator("#" + id).click();
      }
      await expect(page.locator("#inspector")).toBeHidden();
      await page.waitForTimeout(1100);
      await page.keyboard.press("Escape");
      await expect(page.locator("#inspector")).toBeVisible();
      await page.waitForTimeout(750);
      await saveMotion(page, testInfo, {
        file: "inspector-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("書いている間の帯 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await page.locator("#editor .view-lines").click();
      await page.keyboard.press("End");
      await settle(page);
      const bar = page.locator(".editor-bar .chrome");
      const from = elapsed();

      // 出ている帯 → 打つと地が透ける → しばらく打ち続ける → 作品の上でポインタを
      // 動かしても透けたまま → 帯に乗せると戻る (#622 / ADR 0097)。
      await page.waitForTimeout(800);
      await page.keyboard.type(" // quiet while typing", { delay: 60 });
      await expect(bar).toHaveCSS("opacity", "0.19");
      await page.waitForTimeout(800);
      await page.mouse.move(640, 300, { steps: 8 });
      await page.waitForTimeout(600);
      await page.mouse.move(660, 20, { steps: 8 });
      await expect(bar).toHaveCSS("opacity", "1");
      await page.waitForTimeout(1000);

      // 帯と、打っているコードの先頭の数行を切り出す。
      await saveMotion(page, testInfo, {
        file: "editor-bar-quiet-motion.webp",
        from,
        clip: { x: 0, y: 0, width: MOTION_VIEWPORT.width, height: 200 },
      });
    } finally {
      await context.close();
    }
  });
}

export const editor: ShotArea = { shots: SHOTS, scenes };
