/**
 * 枠と十字の SVG と、出現の動き「十字 → 線 → 中身」(#416、ADR 0064 追記) の回帰テスト。
 *
 * 時刻表の値そのものは Vitest (`apps/web/test/appear-schedule.test.ts`) が見る。ここでは
 * 実物のブラウザで、メニューとダイアログが SVG を持つこと、閉じ方 (メニューは開く動きを
 * 200ms で逆に再生する・ダイアログは即時)、連打で動きを積まないこと、動きを減らす
 * 設定では動かさないことを見る。
 *
 * 動きの数は Web Animations の `getAnimations({ subtree: true })` を面に対して数える
 * (開閉ボタンの CSS の遷移は数に入らない)。
 */

import { expect, test, type Page } from "@playwright/test";

import { openAccountMenu, openEditor } from "./helpers";

/**
 * 枠と十字を描くドロップダウン (`DropdownMenu`)。帯の右端のメニューはネイティブの
 * `popover` になったので (ADR 0099 決定 5)、帯の「共有」で見る。保存前のエディタでも
 * 出ている (ADR 0110 決定 2)。「ファイル」のメニューで見ていた頃は、それを消した
 * (ADR 0115)。
 */
const MENU = "#share-menu";
const MENU_TOGGLE = "#share-toggle";

/** 面とその中で動いている Web Animations の数。 */
function animationCount(page: Page, selector: string): Promise<number> {
  return page.evaluate(
    (target) =>
      document.querySelector(target)?.getAnimations({ subtree: true }).length ??
      0,
    selector
  );
}

/** 動きが終わる (止めて CSS の状態へ返す) のを待つ。 */
async function waitSettled(page: Page, selector: string): Promise<void> {
  await expect.poll(() => animationCount(page, selector)).toBe(0);
}

test.describe("出現の動き", () => {
  test("メニューは枠の線と十字を 1 枚の SVG に描き、十字 → 線 → 中身で現れる", async ({
    page,
  }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();
    await page.locator(MENU_TOGGLE).click();

    const panel = page.locator(MENU);
    await expect(panel).toBeVisible();
    const frame = panel.locator(":scope > svg.frame");
    await expect(frame).toHaveAttribute("aria-hidden", "true");
    await expect(frame.locator(".frame-cross")).toHaveCount(4);
    await expect(frame.locator(".frame-line")).toHaveCount(4);
    // 項目は内側の器に入り、持ち主の `body` もそこを指す。
    await expect(
      panel.locator(":scope > .menu-body .menu-item")
    ).not.toHaveCount(0);

    // 開いた直後は動いていて、終わると止めて CSS の状態に返す (面は出たまま)。
    expect(await animationCount(page, MENU)).toBeGreaterThan(0);
    await waitSettled(page, MENU);
    await expect(panel).toBeVisible();

    // 十字の中心は線の中心に乗る (同じ座標で描いている)。
    const aligned = await page.evaluate((target) => {
      const svg = document.querySelector(`${target} > svg.frame`);
      const top = svg?.querySelector<SVGLineElement>("[data-side=top]");
      const cross = svg?.querySelector<SVGPathElement>(
        "[data-corner=top-left]"
      );
      const d = cross?.getAttribute("d") ?? "";
      // "M{x-6.5} {y}H{x+6.5}M{x} {y-6.5}V{y+6.5}" の y と、上の線の y を比べる。
      const y = Number(/^M[-\d.]+ ([-\d.]+)H/.exec(d)?.[1]);
      return y === Number(top?.getAttribute("y1"));
    }, MENU);
    expect(aligned).toBe(true);
  });

  test("開き切ったメニューも、開く動きを等速で逆に再生してから隠す (#499)", async ({
    page,
  }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();
    const toggle = page.locator(MENU_TOGGLE);
    await toggle.click();
    await waitSettled(page, MENU);

    const result = await page.evaluate(async (target) => {
      const panel = document.querySelector<HTMLElement>(target);
      if (panel === null) throw new Error("メニューが無い");
      document.querySelector<HTMLElement>("#share-toggle")?.click();
      const animations = panel.getAnimations({ subtree: true });
      await Promise.all(animations.map((animation) => animation.ready));
      const reversing =
        animations.length > 0 &&
        animations.every((animation) => animation.playbackRate === -1);
      const hiddenRightAway = panel.hidden;
      const start = performance.now();
      while (!panel.hidden && performance.now() - start < 2000) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return {
        reversing,
        hiddenRightAway,
        hiddenAfter: performance.now() - start,
        left: panel.getAnimations({ subtree: true }).length,
      };
    }, MENU);

    expect(result.reversing).toBe(true);
    expect(result.hiddenRightAway).toBe(false);
    // 200ms の動きを逆に戻し切って隠れる (描画の間隔ぶんの余裕を見る)。
    expect(result.hiddenAfter).toBeLessThan(500);
    expect(result.left).toBe(0);
  });

  test("開く途中で閉じると逆に戻してから隠し、連打しても動きを積まない", async ({
    page,
  }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();

    const result = await page.evaluate(async (target) => {
      const toggle = document.querySelector<HTMLElement>("#share-toggle");
      const panel = document.querySelector<HTMLElement>(target);
      if (toggle === null || panel === null) throw new Error("メニューが無い");
      const count = (): number => panel.getAnimations({ subtree: true }).length;
      const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => setTimeout(resolve, ms));

      toggle.click();
      const once = count();
      // 開閉を 4 回重ねて (開いたまま) 終える。動きは作り直さず 1 組のまま。
      for (let i = 0; i < 4; i++) toggle.click();
      const mashed = count();

      await wait(80);
      toggle.click(); // 開く途中で閉じる (開く動きは 200ms。80ms 分を等速で戻す)
      // 速さの変更 (`updatePlaybackRate`) は保留され、`ready` で効く。それを待って見る。
      const animations = panel.getAnimations({ subtree: true });
      await Promise.all(animations.map((animation) => animation.ready));
      const reversing =
        animations.length > 0 &&
        animations.every((animation) => animation.playbackRate < 0);
      const hiddenRightAway = panel.hidden;
      await wait(500);
      return {
        once,
        mashed,
        reversing,
        hiddenRightAway,
        hiddenLater: panel.hidden,
        left: count(),
      };
    }, MENU);

    expect(result.once).toBeGreaterThan(0);
    expect(result.mashed).toBe(result.once);
    expect(result.reversing).toBe(true);
    expect(result.hiddenRightAway).toBe(false);
    expect(result.hiddenLater).toBe(true);
    expect(result.left).toBe(0);
  });

  test("ダイアログも枠と十字を持ち、開くたびに現れて、閉じるのは即時", async ({
    page,
  }) => {
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();

    const dialog = page.locator("#login-consent");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(":scope > svg.frame .frame-cross")).toHaveCount(
      4
    );
    // 中身は内側の器へ移り、持ち主が組んだ見出しと答えのボタンはその中にある。
    await expect(dialog.locator(":scope > .frame-body > h2")).toBeVisible();
    await expect(
      dialog.locator(".frame-body .account-consent-proceed")
    ).toBeVisible();
    expect(await animationCount(page, "#login-consent")).toBeGreaterThan(0);

    const closed = await page.evaluate(() => {
      const element =
        document.querySelector<HTMLDialogElement>("#login-consent");
      element?.close();
      return element?.open;
    });
    expect(closed).toBe(false);
    await waitSettled(page, "#login-consent");
  });
});

test.describe("動きを減らす設定", () => {
  test.use({ reducedMotion: "reduce" });

  test("メニューもダイアログも動かさずにすぐ出す", async ({ page }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();
    await page.locator(MENU_TOGGLE).click();
    await expect(page.locator(MENU)).toBeVisible();
    expect(await animationCount(page, MENU)).toBe(0);

    await page.keyboard.press("Escape");
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();
    await expect(page.locator("#login-consent")).toBeVisible();
    expect(await animationCount(page, "#login-consent")).toBe(0);
  });
});
