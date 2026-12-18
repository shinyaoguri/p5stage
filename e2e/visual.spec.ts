import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { hoverGridCard, openDesignMenu, openGrid } from "./shot-scenes";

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
  dialog: { x: 420, y: 240, width: 600, height: 420 },
  grid,
  hover: grid,
};

async function capture(page: Page, scene: keyof typeof clips, target: Locator) {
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
    path: `${out}/${scene}.png`,
    animations: "disabled",
    clip,
  });
}

test.describe("画像差分 @shots", () => {
  test.beforeEach(async ({ page, browser }) => {
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/browser.txt`, browser.version());
    await page.clock.setFixedTime(new Date(time));
  });
  test("メニュー", async ({ page }) => {
    await page.goto("/design#menu-h");
    await ready(page);
    await page.locator("#menu-h").evaluate((e) => e.scrollIntoView());
    const panel = await openDesignMenu(page);
    await capture(page, "menu", panel);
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
