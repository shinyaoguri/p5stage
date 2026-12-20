import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { hoverGridCard, openDesignMenu, openGrid } from "./shot-scenes";
import { compareScene } from "./visual-diff";

const out = "e2e/shots/visual";
const viewport = { width: 1440, height: 900 };
const time = "2026-12-18T00:00:00Z";
test.use({
  viewport,
  deviceScaleFactor: 1,
  colorScheme: "dark",
  reducedMotion: "no-preference",
  locale: "ja-JP",
  timezoneId: "UTC",
});

async function ready(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    document.fonts.forEach((face) => {
      if (face.status === "error")
        throw new Error(`書体を読み込めません: ${face.family}`);
    });
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => {}))
    );
  });
}

// どちらの版でも同じ座標で外側まで撮る。枠が動いたときに切り出し位置で相殺しない。
const grid = { x: 330, y: 550, width: 510, height: 350 };
const clips = {
  menu: { x: 48, y: 50, width: 344, height: 420 },
  // 保存先・保持期間・退避方法まで載る同意画面を、中央を動かさずに収める (#1166)。
  dialog: { x: 420, y: 130, width: 600, height: 640 },
  grid,
  hover: grid,
};

async function capture(
  page: Page,
  scene: keyof typeof clips,
  target: Locator,
  path = `${out}/${scene}.png`
) {
  await ready(page);
  const clip = clips[scene];
  // 版や環境の違いで対象が領域から外れたら、空の画像同士を一致にしない。
  const box = await target.boundingBox();
  if (
    !box ||
    box.x < clip.x + 8 ||
    box.y < clip.y + 8 ||
    box.x + box.width > clip.x + clip.width - 8 ||
    box.y + box.height > clip.y + clip.height - 8
  ) {
    throw new Error(`${scene} が撮影範囲外: ${JSON.stringify(box)}`);
  }
  await page.screenshot({
    path,
    animations: "disabled",
    clip,
  });
}

async function captureMenu(page: Page, path?: string) {
  // scrollIntoView の移動量は整数になり、前の節の高さの端数がメニューの位置に残る。
  // 比較用の撮影だけ、部品の節より前と、節内のメニュー見出しより前をレイアウトから外す。
  // 後ろの見本と説明は、見出しまでスクロールするための高さを保って隠す (#1077)。
  await page.addStyleTag({
    content: `
      #design > :has(~ #components), #components > :has(~ #menu-h) { display: none; }
      #design > #components ~ *, #components > #design-menu ~ * { visibility: hidden; }
    `,
  });
  await ready(page);
  await page.locator("#menu-h").evaluate((e) => e.scrollIntoView());
  const panel = await openDesignMenu(page);
  await capture(page, "menu", panel, path);
}

test.describe("画像差分 @shots", () => {
  test.beforeEach(async ({ page, browser }) => {
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/browser.txt`, browser.version());
    await page.clock.setFixedTime(new Date(time));
  });
  test("メニュー", async ({ page }) => {
    await page.goto("/design");
    await captureMenu(page);
  });
  test("メニューの前後は差に出ず、枠線とボタンとの間隔は差に出る", async ({
    page,
  }, testInfo) => {
    // PR に載せる画像とは別の場所で、同じ撮影と画素比較を試す (#1066)。
    const before = testInfo.outputPath("before.png");
    const after = testInfo.outputPath("after.png");
    const diff = testInfo.outputPath("diff.png");
    await page.goto("/design");
    await captureMenu(page, before);

    await page.reload();
    await page.locator("#sizes ul").evaluate((list) => {
      const row = document.createElement("li");
      row.style.height = "20.5px";
      list.append(row);
    });
    await captureMenu(page, after);
    expect((await compareScene(before, after, diff)).kind).toBe("same");

    // 次の見本の種類や並びが変わっても、メニューの比較に混ざらない (#1077)。
    await page.reload();
    await page.locator("#design-menu").evaluate((menu) => {
      const sample = document.createElement("div");
      sample.style.cssText = "height: 420px; background: white";
      menu.after(sample);
    });
    await captureMenu(page, after);
    const next = await compareScene(before, after, diff);
    expect(next.kind, next.detail).toBe("same");

    await page.reload();
    await page.addStyleTag({
      content: "#design-menu-dynamic-panel .frame-line { stroke-width: 4px; }",
    });
    await captureMenu(page, after);
    expect((await compareScene(before, after, diff)).kind).toBe("changed");

    await page.reload();
    await page
      .locator("#design-menu-dynamic-panel")
      .evaluate((el) => el.style.setProperty("--menu-anchor-gap", "14px"));
    await captureMenu(page, after);
    expect((await compareScene(before, after, diff)).kind).toBe("changed");
  });
  test("メニューが固定の撮影範囲を外れたら比較しない", async ({
    page,
  }, testInfo) => {
    await page.goto("/design");
    await page
      .locator("#design-menu-dynamic-panel")
      .evaluate((el) => el.style.setProperty("--menu-anchor-gap", "420px"));
    await expect(
      captureMenu(page, testInfo.outputPath("outside.png"))
    ).rejects.toThrow("menu が撮影範囲外");
  });
  test("同意ダイアログ", async ({ page }) => {
    await openGrid(page);
    await page
      .locator("#site-account")
      .getByRole("button", { name: "ログイン" })
      .click();
    const dialog = page.locator("#login-consent");
    await expect(dialog).toBeVisible();
    await capture(page, "dialog", dialog);
  });
  test("一覧と白枠", async ({ page }) => {
    await openGrid(page);
    // e2e-crowd には動画も再生する版もない。グリッドの 2 行目まで待つ。
    await expect(page.locator("a.card").nth(10)).toBeVisible();
    await capture(page, "grid", page.locator("a.card").first());
    const card = await hoverGridCard(page);
    await capture(page, "hover", card);
  });
});
