/** 画面の証跡: 画面をまたぐもの (配色・遷移・ダイアログ・更新の札) と、ほかの単独のページ。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect, test } from "@playwright/test";

import { BETA_ORIGIN, serveAsBeta } from "../beta-origin";
import { FAKE_VIEWER } from "../fake-github/viewer";
import {
  addFile,
  answerConfirm,
  confirmDialog,
  fileTab,
  login,
  openAccountMenu,
  openEditor,
  openInfoPanel,
  readDraftFile,
  saveNewSketch,
  typeIntoEditor,
} from "../helpers";
import { WEB_ORIGIN } from "../origins";
import {
  captureFor,
  SEED_AUTHOR,
  SEED_SKETCH,
  MOTION_VIEWPORT,
  settle,
  type ShotArea,
} from "./capture";
import { pickTheme, setTheme, themePanel } from "../theme";

const SHOTS = [
  {
    file: "admin.png",
    caption: "管理画面 (1280×800 — 1 画面に収める。スクロールなし)",
  },
  { file: "admin-narrow.png", caption: "管理画面 (390 — 縦に積む)" },
  {
    file: "admin-deployments.png",
    caption: "配信の状況 (1280 — 3 環境の差と、次に出る変更 #1280)",
  },
  {
    file: "admin-deployments-narrow.png",
    caption: "配信の状況 (390 — 縦の線)",
  },
  {
    file: "not-found.png",
    caption: "404 ページ (1280 — 短いページでもフッターは画面の下端)",
  },
  { file: "not-found-narrow.png", caption: "404 ページ (390 — 縦に積む)" },
  {
    file: "privacy-research-stats.png",
    caption:
      "プライバシーポリシーの「研究用の統計」の節と停止の操作 (390・送っている — #853 / 作品情報のパネルの「研究用の統計について」から辿る)",
  },
  {
    file: "privacy-research-stats-off.png",
    caption: "同じ節で止めた後 (390・暗 — 再開の操作と、取り除けない旨)",
  },
  {
    file: "sponsor-narrow.png",
    caption:
      "運営への支援のページ (390 — 下端のフッターの「支援する」から辿る #729)",
  },
  {
    file: "update-notice-editor.png",
    caption:
      "p5stage の更新の札 #854 — エディタの帯 (メニューの手前。押したときだけ読み直す)",
  },
  {
    file: "update-notice-sketch.png",
    caption: "p5stage の更新の札 #854 — 作品ページの帯 (明)",
  },
  {
    file: "bar-transition-motion.webp",
    caption:
      "エディタ ⇄ 作品ページ (動き) — 「‹ 作品ページへ」で移り、「エディタで開く」で戻る。帯の右の群と実行面は留まり、出口・名札・保存の状態だけが入れ替わる (ADR 0099 決定 2・7)",
  },
  {
    file: "menu-appear-motion.webp",
    caption:
      "メニューの出現 (動き) — 右上から十字なしで線 → 面 → 文字の順に開く。開き切った後も開く途中も、その姿から薄く消える (ADR 0154)",
  },
  {
    file: "dialog-appear-motion.webp",
    caption:
      "ダイアログの出現 (動き) — ログインの同意。十字 → 線 → 地 → 中身が項目ごとにずれて出る。通常の出現の半分の長さ (#471)。閉じるのは即時 (#416)",
  },
  {
    file: "page-transition-motion.webp",
    caption:
      "ページ遷移 (動き) — トップ → 作品の一覧 → トップ。ヘッダーは留まり、本文だけがクロスフェードで入れ替わる (#599 / ADR 0095)",
  },
  {
    file: "confirm-danger.png",
    caption:
      "取り消せない操作の確認 (エディタのファイルの削除) — 墨の枠と十字、右寄せの [やめる][削除する]。危険な答えは珊瑚の枠と文字で塗らない。最初のフォーカスは「やめる」 #471",
  },
  {
    file: "confirm-narrow.png",
    caption:
      "確認の問い (390 — 作品の削除。狭い画面でも答えは縦に積まず右寄せ #471)",
  },
  {
    file: "confirm-beta.png",
    caption:
      "Beta の戻せない操作 #1235 — 作品の削除を押したとき、問いの代わりに本番の同じ画面へ案内する",
  },
  {
    file: "beta-notice.png",
    caption: "Beta を初めて開いたときの案内 #1236 (端末ごとに 1 度だけ)",
  },
  {
    file: "beta-closed.png",
    caption:
      "閉じた Beta の /edit #1236 — 残った下書きを手元に保存できる。下書きが無ければ本番へ移る",
  },
  {
    file: "needs-beta-sketch.png",
    caption:
      "Beta の機能を使った作品を本番で開いたとき #1237 — 中身の代わりに Beta へ案内する",
  },
  {
    file: "needs-beta-editor.png",
    caption: "同じ作品を本番のエディタで開いたとき #1237",
  },
  {
    file: "needs-beta-stage.png",
    caption: "Beta の機能を使ったステージの詳細 #1237 — 本人の退避だけを残す",
  },
  {
    file: "confirm-motion.webp",
    caption:
      "確認の問いの出現 (動き) — 十字 → 線 → 中身を通常の出現の半分の長さで。「やめる」で即座に閉じ、もう一度開いて「削除する」でファイルが消える #471",
  },
  {
    file: "home-light.png",
    caption: "トップ (テーマ「ライト」 #1298)",
  },
  {
    file: "sketch-page-light.png",
    caption: "作品ページ (テーマ「ライト」 #1298)",
  },
  {
    file: "theme-picker.png",
    caption:
      "テーマを選ぶ画面 — フッターから開き、後ろのページで確かめる #1298",
  },
  {
    file: "theme-picker-narrow.png",
    caption:
      "テーマを選ぶ画面 (狭い幅) — 自分の色。読めない主色は寄せて知らせる #1298",
  },
  {
    file: "theme-editor.png",
    caption: "エディタ — テーマ「ローズ」。既定の配色も地に合わせる #1298",
  },
  {
    file: "editor-light.png",
    caption: "エディタ (テーマ「ライト」— 既定の配色は紙の影の構文色 #1298)",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("ライト @shots", async ({ page }) => {
    await setTheme(page, "light");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("#logo-stage")).toHaveAttribute(
      "data-state",
      /^(playing|stopped)$/
    );
    await settle(page);
    await page.screenshot({ path: shotPath("home-light.png"), fullPage: true });

    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    await expect(page.locator("#stage iframe")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-light.png") });

    // エディタ。既定テーマは紙の札と、紙の札の構文色で作品に重ねる。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await settle(page);
    await page.screenshot({ path: shotPath("editor-light.png") });
  });

  test("テーマを選ぶ画面 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await page.locator("#site-footer-theme").click();
    await pickTheme(page, "lavender");
    await settle(page);
    await page.screenshot({ path: shotPath("theme-picker.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await pickTheme(page, "custom");
    const colors = { 背景: "#fff3d6", 文字: "#3a1f00", 主色: "#ff9d00" };
    for (const [name, color] of Object.entries(colors)) {
      await themePanel(page).getByLabel(name, { exact: true }).fill(color);
    }
    await settle(page);
    await page.screenshot({ path: shotPath("theme-picker-narrow.png") });

    await setTheme(page, { id: "rose", custom: null });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await settle(page);
    await page.screenshot({ path: shotPath("theme-editor.png") });
  });

  test("管理画面 @shots", async ({ page }) => {
    // 数字が 0 ばかりの画面では表の濃淡が読めないので、1 つ保存してから撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    await page.request.get("/__scheduled");
    await page.goto("/admin");
    await expect(page.locator("#activity")).toBeVisible();
    await settle(page);
    // 1 画面に収まることが見どころなので、ページ全体ではなく画面の分だけ撮る。
    await page.screenshot({ path: shotPath("admin.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("admin-narrow.png"),
      fullPage: true,
    });

    await page.goto("/admin/deployments");
    await settle(page);
    await page.screenshot({
      path: shotPath("admin-deployments-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await settle(page);
    await page.screenshot({ path: shotPath("admin-deployments.png") });
  });

  test("404 ページ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/no-such-page");
    await expect(page.locator(".stage[data-ready]")).toBeAttached();
    // 点は散った位置から「404」の形へ集まってくるので、揃うまで待つ。
    await page.waitForTimeout(2000);
    await page.screenshot({ path: shotPath("not-found.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(2000);
    await page.screenshot({
      path: shotPath("not-found-narrow.png"),
      fullPage: true,
    });
  });

  test("研究用の統計の節 @shots", async ({ page }) => {
    // 案 B (#827) の本実装 (#853)。節だけを切り出し、止める前と後を撮る。
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, "light");
    await page.goto("/privacy#research-stats");
    const section = page.locator("#research-stats");
    const stop = page.locator("#research-stats-stop");
    await expect(stop).toBeVisible();
    // 要素の撮影では貼り付くヘッダーが途中に写るので、頭に戻してページ全体から切り出す。
    const shoot = async (file: (typeof SHOTS)[number]["file"]) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page);
      const box = await section.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          x: rect.left + window.scrollX,
          y: rect.top + window.scrollY,
          width: rect.width,
          height: rect.height,
        };
      });
      await page.screenshot({
        path: shotPath(file),
        fullPage: true,
        clip: box,
      });
    };
    await shoot("privacy-research-stats.png");

    await stop.click();
    await expect(page.locator("#research-stats-resume")).toBeVisible();
    await setTheme(page, "dark");
    await shoot("privacy-research-stats-off.png");
  });

  test("運営への支援のページ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, "light");
    await page.goto("/sponsor");
    await expect(page.locator("main#sponsor")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: shotPath("sponsor-narrow.png"),
      fullPage: true,
    });
  });

  test("p5stage の更新の札 @shots", async ({ page }) => {
    // 本番の版が変わった場面を、`/api/revision` の差し替えと時計の早送りで作る
    // (e2e/update-notice.spec.ts と同じ)。
    await page.clock.install();
    await page.route("**/api/revision", (route) =>
      route.fulfill({ json: { sha: "f".repeat(40) } })
    );
    const showTag = async () => {
      for (const time of ["05:00", "02:00"]) {
        await Promise.all([
          page.waitForResponse("**/api/revision"),
          page.clock.fastForward(time),
        ]);
      }
      await expect(page.locator("#update-tag")).toBeVisible();
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await setTheme(page, "dark");
    await openEditor(page);
    await showTag();
    await settle(page);
    await page.screenshot({
      path: shotPath("update-notice-editor.png"),
      clip: { x: 0, y: 0, width: 1280, height: 120 },
    });

    await setTheme(page, "light");
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await showTag();
    await settle(page);
    await page.screenshot({
      path: shotPath("update-notice-sketch.png"),
      clip: { x: 0, y: 0, width: 1280, height: 120 },
    });
  });

  test("ページ遷移 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto("/");
      await settle(page);
      const from = elapsed();

      // トップ → ヘッダーの「作品」で一覧 → ロゴでトップへ戻る。帯が留まるのを見せる。
      await page.waitForTimeout(800);
      await page
        .locator(".site-header .site-nav-link", { hasText: "作品" })
        .click();
      await page.waitForURL("**/explore");
      await page.waitForTimeout(1200);
      await page.locator(".site-header .bar-logo").click();
      await page.waitForURL((url) => url.pathname === "/");
      await page.waitForTimeout(1200);

      await saveMotion(page, testInfo, {
        file: "page-transition-motion.webp",
        from,
        clip: {
          x: 0,
          y: 0,
          width: MOTION_VIEWPORT.width,
          height: MOTION_VIEWPORT.height,
        },
      });
    } finally {
      await context.close();
    }
  });

  test("エディタと作品ページの行き来 (動き) @shots", async ({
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
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await login(page);
      await saveNewSketch(page, "tidal-glow-transition", "public");
      await expect(page.locator("#sketch-page-exit")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 作品ページへ移り、作品が描かれてから「エディタで開く」で戻る。
      await page.waitForTimeout(600);
      await page.locator("#sketch-page-exit").click();
      await expect(page.locator(".sketch-page")).toBeVisible();
      await expect(page.locator("#stage iframe")).toBeVisible();
      await page.waitForTimeout(1500);
      await page.locator("#sketch-edit-link").click();
      await expect(page.locator(".editor-bar")).toBeVisible();
      await page.waitForTimeout(1500);

      // 帯と作品の上の方。帯の右の群が動かないことと、実行面が留まることが見える高さ。
      await saveMotion(page, testInfo, {
        file: "bar-transition-motion.webp",
        from,
        clip: { x: 0, y: 0, width: MOTION_VIEWPORT.width, height: 360 },
      });
    } finally {
      await context.close();
    }
  });

  test("メニューの出現 (動き) @shots", async ({ browser }, testInfo) => {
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
      await settle(page);
      const toggle = page.locator("#account-menu-toggle");
      const panel = page.locator("#account-menu");
      const from = elapsed();

      // 1 回目は開き切ってから、2 回目は開く動き (200ms) の途中で閉じて薄く消す。
      await page.waitForTimeout(600);
      await toggle.click();
      await expect(panel).toBeVisible();
      await page.waitForTimeout(2000);
      await toggle.click();
      await expect(panel).toBeHidden();
      await page.waitForTimeout(800);
      await toggle.click();
      await page.waitForTimeout(80);
      await toggle.click();
      await expect(panel).toBeHidden();
      await page.waitForTimeout(800);

      // 面は右上に開く。外枠と開閉ボタンが入るよう右上を切り出す。
      await saveMotion(page, testInfo, {
        file: "menu-appear-motion.webp",
        from,
        clip: {
          x: MOTION_VIEWPORT.width - 400,
          y: 0,
          width: 400,
          height: 240,
        },
      });
    } finally {
      await context.close();
    }
  });

  test("確認の問い @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");
    await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("confirm-danger.png") });
    await answerConfirm(page, "やめる");

    // 作品ページの削除 (箇条の多い問い) を狭い画面で。
    await login(page);
    const id = await saveNewSketch(page, "消す前の確認", "unlisted");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    // 削除は「情報」の中にある (#712)。
    await openInfoPanel(page);
    await page.locator("#sketch-delete-button").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("confirm-narrow.png") });
    await answerConfirm(page, "やめる");

    // 同じ作品を Beta で開いて削除を押す。
    await page.setViewportSize({ width: 1280, height: 800 });
    await serveAsBeta(page);
    await page.goto(`${BETA_ORIGIN}/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await openInfoPanel(page);
    await page.locator("#sketch-delete-button").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("confirm-beta.png") });
  });

  test("Beta の案内と閉じた画面 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const beta = await serveAsBeta(page, { notice: true });
    await page.goto(`${BETA_ORIGIN}/`);
    await expect(page.locator("#beta-notice")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("beta-notice.png") });
    await page.getByRole("button", { name: "Beta を使う" }).click();

    await page.goto(`${BETA_ORIGIN}/edit`);
    await expect(page.locator(".monaco-editor").first()).toBeVisible();
    await typeIntoEditor(page, "// e2e-draft");
    await expect.poll(() => readDraftFile(page)).toContain("e2e-draft");
    beta.close();
    await page.goto(`${BETA_ORIGIN}/edit`);
    await expect(page.locator("#beta-closed-list li")).toHaveCount(1);
    await settle(page);
    await page.screenshot({ path: shotPath("beta-closed.png") });
  });

  test("Beta の機能を使った作品とステージ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/edit");
    await login(page);
    await page.goto("/s/E2ENeedsBeta0001");
    await expect(page.locator(".sketch-notice")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("needs-beta-sketch.png") });
    await page.goto("/edit?sketch=E2ENeedsBeta0001");
    await expect(
      page.getByRole("button", { name: "Beta で開く" })
    ).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("needs-beta-editor.png") });
    await page.goto("/stages/e2ee0000-0000-4000-8000-000000000001");
    await settle(page);
    await page.screenshot({ path: shotPath("needs-beta-stage.png") });
  });

  test("確認の問い (動き) @shots", async ({ browser }, testInfo) => {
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
      await addFile(page, "memo.txt");
      await typeIntoEditor(page, "e2e-memo");
      await settle(page);
      const from = elapsed();

      const remove = fileTab(page, "memo.txt").locator(".file-tab-remove");
      await page.waitForTimeout(600);
      await remove.click();
      await expect(confirmDialog(page)).toBeVisible();
      await page.waitForTimeout(1500);
      await answerConfirm(page, "やめる");
      await page.waitForTimeout(800);
      await remove.click();
      await page.waitForTimeout(1500);
      await answerConfirm(page, "削除する");
      await expect(fileTab(page, "memo.txt")).toHaveCount(0);
      await page.waitForTimeout(800);

      await saveMotion(page, testInfo, {
        file: "confirm-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("ダイアログの出現 (動き) @shots", async ({ browser }, testInfo) => {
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
      await openAccountMenu(page);
      await settle(page);
      const from = elapsed();

      await page.waitForTimeout(600);
      await page
        .locator("#account-menu .menu-item")
        .filter({ hasText: "ログイン" })
        .click();
      const dialog = page.locator("#login-consent");
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(2000);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(800);

      await saveMotion(page, testInfo, {
        file: "dialog-appear-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });
}

export const site: ShotArea = { shots: SHOTS, scenes };
