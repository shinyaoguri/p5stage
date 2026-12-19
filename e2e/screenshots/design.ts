/** 画面の証跡: 見本帳 /design (部品と試行)。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect, test } from "@playwright/test";

import { openDesignMenu } from "../shot-scenes";
import { WEB_ORIGIN } from "../origins";
import {
  captureFor,
  MOTION_PADDING,
  MOTION_VIEWPORT,
  settle,
  type ShotArea,
} from "./capture";

const SHOTS = [
  { file: "stage-list-a.png", caption: "ステージ一覧 A · 模型から探す #1096" },
  {
    file: "stage-list-b.png",
    caption: "ステージ一覧 B · 出力と持ち主で探す #1096",
  },
  {
    file: "stage-page-a.png",
    caption: "ステージ詳細 A · 模型の下に説明と操作 #1096",
  },
  {
    file: "stage-page-b.png",
    caption: "ステージ詳細 B · 模型の横に操作 #1096",
  },
  {
    file: "stage-pages-mobile.png",
    caption: "390px でのステージ一覧 A と B #1096",
  },
  {
    file: "stage-pages-motion.webp",
    caption: "ステージを開いて視点を変え、一覧に戻る #1096",
  },
  {
    file: "design-dark.png",
    caption: "見本帳 /design (暗 — トークンと共通部品 #571)",
  },
  { file: "design-light.png", caption: "見本帳 /design (明)" },
  {
    file: "cast-cue.png",
    caption: "Cast の幕間の演出5種類とこのブラウザでの選択 #1083",
  },
  {
    file: "cast-cue-motion.webp",
    caption: "Cast の全画面で A → B → C と切り替え、作品に戻る（動き）#1079",
  },
  {
    file: "cast-art-motion.webp",
    caption: "Cast の幕間で星群から等高線へ（動き）#1083",
  },
  {
    file: "grid-caption.png",
    caption: "作品一覧の左下の札とライブの印（案 A、暗） #990",
  },
  {
    file: "grid-caption-narrow.png",
    caption: "作品一覧の左下の札（案 A、390px、明） #990",
  },
  {
    file: "profile-look-wide.png",
    caption:
      "プロフィールの見た目の案 #492 (1280・明 — 作者の画面。A は上で直す / B は横に見本 / C は組み合わせから)",
  },
  {
    file: "profile-look-narrow.png",
    caption:
      "プロフィールの見た目の案 #492 (390・暗 — 読みにくい色で保存できない状態)",
  },
  {
    file: "design-menu.png",
    caption:
      "メニュー (見本帳・暗 ADR 0154) — 開閉はブラウザの popover。外枠は十字のない四辺で、HTML に描く項目と JS が組む項目が同じ形になる",
  },
  {
    file: "design-menu-motion.webp",
    caption:
      "メニューの開閉 (動き・1/5 の速さ ADR 0154) — 開閉ボタンの側 (右上) から線 → 面 → 文字で 200ms に現れ、閉じるときは全体を 200ms で薄く消す",
  },
  {
    file: "hover-motion.webp",
    caption:
      "共通のホバー #795 — ボタン・タグの四隅の標線と、作品の白枠・札の反転",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("ステージの一覧と詳細の比較 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1152, height: 1080 });
    await page.goto("/design#trial-stage-pages");
    await settle(page);
    const trial = page.locator("#trial-stage-pages");
    for (const [label, list, detail] of [
      ["A", "stage-list-a.png", "stage-page-a.png"],
      ["B", "stage-list-b.png", "stage-page-b.png"],
    ] as const) {
      const sample = trial.locator('[data-option="' + label + '"]');
      await sample.screenshot({ path: shotPath(list) });
      await sample.locator("[data-open-stage]").first().click();
      await page.mouse.move(0, 0);
      await sample.screenshot({ path: shotPath(detail) });
      await sample.locator("[data-back]:visible").click();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.mouse.move(0, 0);
    await trial.screenshot({ path: shotPath("stage-pages-mobile.png") });
  });
  test("ステージの一覧と詳細の往復 @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 816, height: 760 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/design#trial-stage-pages");
      const sample = page.locator("#trial-stage-pages [data-option=B]");
      await settle(page);
      await sample.evaluate((el) => el.scrollIntoView({ block: "start" }));
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(420);
      await sample.locator("[data-open-stage]").first().click();
      await page.waitForTimeout(520);
      await sample.getByRole("button", { name: "上から" }).click();
      await page.waitForTimeout(520);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(360);
      await saveMotion(page, info, {
        file: "stage-pages-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
    } finally {
      await context.close();
    }
  });

  test("見本帳 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/design");
    await expect(page.locator("#design-frame svg.frame")).toBeAttached();
    await page.locator("#components .button-primary").hover();
    await settle(page);
    await page.screenshot({
      path: shotPath("design-dark.png"),
      fullPage: true,
    });

    await page.emulateMedia({ colorScheme: "light" });
    await settle(page);
    await page.screenshot({
      path: shotPath("design-light.png"),
      fullPage: true,
    });
  });

  test("Cast の出力窓の合図 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await page.goto("/design#trial-cast-cue");
    await settle(page);
    const trial = page.locator("#trial-cast-cue");
    await trial.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await trial.screenshot({ path: shotPath("cast-cue.png") });
  });

  for (const [start, file, intervals] of [
    ["A", "cast-cue-motion.webp", [2600, 4800, 2500]],
    ["D", "cast-art-motion.webp", [3500, 3500]],
  ] as const) {
    test(`Cast の出力窓の合図 (${start} からの動き) @shots`, async ({
      browser,
    }, testInfo) => {
      test.setTimeout(60_000);
      const size =
        start === "D"
          ? { width: 384, height: 216 }
          : { width: 480, height: 270 };
      const context = await browser.newContext({
        baseURL: WEB_ORIGIN,
        viewport: size,
        recordVideo: { dir: testInfo.outputPath("video"), size },
      });
      try {
        const page = await context.newPage();
        const startedAt = Date.now();
        await page.goto("/design#trial-cast-cue");
        await page
          .locator(`#trial-cast-cue [data-option=${start}] button`)
          .click();
        await expect(page.locator("[data-screen]:fullscreen")).toBeVisible();
        const from = (Date.now() - startedAt) / 1000;
        for (const [index, ms] of intervals.entries()) {
          if (index > 0) await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(ms);
        }
        if (start === "A") {
          await page.keyboard.press("Space");
          await page.waitForTimeout(1600);
        }
        await saveMotion(page, testInfo, {
          file,
          from,
          clip: { x: 0, y: 0, ...size },
        });
      } finally {
        await context.close();
      }
    });
  }

  test("作品一覧の左下の札 @shots", async ({ page }) => {
    await page.goto("/design#sketch-grid-h");
    const sample = page.locator("#sketch-grid-specimen");
    for (const [width, colorScheme, file] of [
      [1280, "dark", "grid-caption.png"],
      [390, "light", "grid-caption-narrow.png"],
    ] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await sample.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await sample.screenshot({ path: shotPath(file) });
    }
  });

  test("プロフィールの見た目の案 @shots", async ({ page }) => {
    const trial = page.locator("#trial-profile-look");
    // 縦に長いので、上に留まるヘッダーが途中に写らない高さで撮る。
    await page.setViewportSize({ width: 1280, height: 4000 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/design");
    await expect(trial.locator('[data-part="headline"]').first()).toBeVisible();
    await settle(page);
    await trial.screenshot({ path: shotPath("profile-look-wide.png") });

    await page.setViewportSize({ width: 390, height: 5600 });
    await page.emulateMedia({ colorScheme: "dark" });
    await trial.locator('[data-option="A"] [data-edit="fg"]').click();
    await trial.locator('[data-option="C"] summary').click();
    for (const field of await trial.locator('[data-color="dark.fg"]').all()) {
      await field.fill("#7a5a48");
    }
    await settle(page);
    await trial.screenshot({ path: shotPath("profile-look-narrow.png") });
  });

  test("メニュー @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/design#menu-h");
    await settle(page);
    const specimen = page.locator("#design-menu");
    const panel = await openDesignMenu(page);
    // 見本の帯と、開いたパネルがまるごと入る範囲。
    const [a, b] = await Promise.all([
      specimen.boundingBox(),
      panel.boundingBox(),
    ]);
    const x = Math.max(0, Math.min(a!.x, b!.x) - 16);
    const y = Math.max(0, a!.y - 16);
    const right = Math.min(
      page.viewportSize()!.width,
      Math.max(a!.x + a!.width, b!.x + b!.width) + 16
    );
    const bottom = Math.max(a!.y + a!.height, b!.y + b!.height) + 16;
    await page.screenshot({
      path: shotPath("design-menu.png"),
      clip: { x, y, width: right - x, height: bottom - y },
    });
  });

  test("共通のホバー (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      colorScheme: "dark",
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const start = Date.now();
      await page.goto("/");
      await settle(page);
      const from = (Date.now() - start) / 1000;
      for (const selector of [
        ".actions .button-primary",
        ".actions .button:not(.button-primary)",
      ]) {
        await page.locator(selector).hover();
        await page.waitForTimeout(600);
      }
      await page.mouse.move(0, 0);
      await page.goto("/tags/e2e-tag");
      await settle(page);
      for (const selector of [
        ".tag-chips a[aria-current]",
        ".grid-dense a.card",
      ]) {
        await page.locator(selector).first().hover();
        await page.waitForTimeout(600);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await saveMotion(page, testInfo, {
        file: "hover-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("メニューの開閉 (動き) @shots", async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/design#menu-h");
      await settle(page);
      // 開閉の 200ms は 15fps の録画では数コマにしかならないので、1/5 の速さで見せる
      // (WAAPI と CSS の transition の両方に効く)。
      const cdp = await context.newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.2 });

      const specimen = await page.locator("#design-menu").boundingBox();
      const from = elapsed();
      let bottom = 0;
      for (const kind of ["dynamic", "static"] as const) {
        const panel = page.locator(`#design-menu-${kind}-panel`);
        await page.waitForTimeout(500);
        await page.locator(`#design-menu-${kind} > button`).click();
        await page.waitForTimeout(1800);
        const box = await panel.boundingBox();
        bottom = Math.max(bottom, box!.y + box!.height);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1500);
      }

      // 見本の帯と、開いたパネルの下端まで。
      const y = Math.max(0, specimen!.y - MOTION_PADDING);
      await saveMotion(page, testInfo, {
        file: "design-menu-motion.webp",
        from,
        clip: {
          x: 0,
          y,
          width: MOTION_VIEWPORT.width,
          height: Math.min(
            MOTION_VIEWPORT.height - y,
            bottom + MOTION_PADDING - y
          ),
        },
      });
    } finally {
      await context.close();
    }
  });
}

export const design: ShotArea = { shots: SHOTS, scenes };
