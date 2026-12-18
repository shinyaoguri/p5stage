/**
 * 枠と十字の SVG と、出現の動き「十字 → 線 → 中身」(#416、ADR 0064 追記) の回帰テスト。
 *
 * 時刻表の値そのものは Vitest (`apps/web/test/appear-schedule.test.ts`) が見る。ここでは
 * 実物のブラウザで、メニューとダイアログが SVG を持つこと、閉じ方 (メニューは全体を
 * 200ms で薄くする — ADR 0154・ダイアログは即時)、連打で動きを積まないこと、動きを減らす
 * 設定では動かさないことを見る。
 *
 * 動きの数は Web Animations の `getAnimations({ subtree: true })` を面に対して数える
 * (開閉ボタンの CSS の遷移は数に入らない)。
 */

import { expect, test, type Page } from "@playwright/test";

import { openAccountMenu, openEditor } from "./helpers";

/**
 * 枠を描くドロップダウン (`DropdownMenu`)。帯の右端のメニューも同じ部品だが
 * (ADR 0154)、ここでは帯の「共有」で見る。保存前のエディタでも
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
  test("メニューは十字を描かず、線 → 面 → 中身で現れる", async ({ page }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();
    await page.locator(MENU_TOGGLE).click();

    const panel = page.locator(MENU);
    await expect(panel).toBeVisible();
    const frame = panel.locator(":scope > svg.frame");
    await expect(frame).toHaveAttribute("aria-hidden", "true");
    expect(await frame.locator(".frame-cross").count()).toBe(0);
    await expect(frame.locator(".frame-line")).toHaveCount(4);
    // 項目は内側の器に入り、持ち主の `body` もそこを指す。
    await expect(
      panel.locator(":scope > .menu-body .menu-item")
    ).not.toHaveCount(0);

    // 開いた直後は動いていて、終わると止めて CSS の状態に返す (面は出たまま)。
    expect(await animationCount(page, MENU)).toBeGreaterThan(0);
    await waitSettled(page, MENU);
    await expect(panel).toBeVisible();

    // パネルは top layer に出て (popover)、開閉ボタンの下に右端をそろえて置かれる。
    expect(await panel.evaluate((el) => el.matches(":popover-open"))).toBe(
      true
    );
    const [panelBox, toggleBox] = await Promise.all([
      panel.boundingBox(),
      page.locator(MENU_TOGGLE).boundingBox(),
    ]);
    expect(panelBox!.y).toBeGreaterThan(toggleBox!.y + toggleBox!.height);
    expect(
      Math.abs(
        panelBox!.x + panelBox!.width - (toggleBox!.x + toggleBox!.width)
      )
    ).toBeLessThan(1);

    // 開き切った後も、地と四辺以外の印は置かない。
    await expect(
      frame.locator(":scope > :not(.frame-ground, .frame-line)")
    ).toHaveCount(0);
  });

  test("開き切ったメニューは、閉じると全体を 200ms で薄くしてから消える (ADR 0154)", async ({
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
      const drawn = (): boolean => getComputedStyle(panel).display !== "none";
      document.querySelector<HTMLElement>("#share-toggle")?.click();
      const closed = !panel.matches(":popover-open");
      const drawnRightAway = drawn();
      const crosses = panel.querySelectorAll(".frame-cross").length;
      // 枠や中身を逆に再生しない (薄くするのはパネル全体の CSS)。
      const reversing = panel
        .getAnimations({ subtree: true })
        .some((animation) => animation.playbackRate < 0);
      const start = performance.now();
      while (drawn() && performance.now() - start < 2000) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return {
        closed,
        crosses,
        drawnRightAway,
        reversing,
        goneAfter: performance.now() - start,
        left: panel.getAnimations({ subtree: true }).length,
      };
    }, MENU);

    expect(result.closed).toBe(true);
    expect(result.crosses).toBe(0);
    expect(result.drawnRightAway).toBe(true);
    expect(result.reversing).toBe(false);
    // 200ms で薄くし終えて消える (描画の間隔ぶんの余裕を見る)。
    expect(result.goneAfter).toBeLessThan(500);
    expect(result.left).toBe(0);
  });

  test("開く途中で閉じるとその姿のまま止めて薄くし、連打しても動きを積まない", async ({
    page,
  }) => {
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await expect(page.locator(MENU_TOGGLE)).toBeVisible();

    const result = await page.evaluate(async (target) => {
      const toggle = document.querySelector<HTMLElement>("#share-toggle");
      const panel = document.querySelector<HTMLElement>(target);
      if (toggle === null || panel === null) throw new Error("メニューが無い");
      // 数えるのは開く動き (Web Animations) だけ。閉じかけで開き直すと、閉じる側の CSS の
      // transition (`overlay` / `display`) が少しの間残るが、それは積まれる動きではない。
      const count = (): number =>
        panel
          .getAnimations({ subtree: true })
          .filter((animation) => !(animation instanceof CSSTransition)).length;
      const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => setTimeout(resolve, ms));
      // 開く動きは、表示が組み上がった後 (`toggle` イベント。後から届く) に始まる。
      // 動き (200ms) が終わる前に数える。
      const settleOpen = (): Promise<void> => wait(40);

      // 共有のメニューは中身を後から足す。一度開き切って閉じ、中身がそろってから数える。
      toggle.click();
      await wait(400);
      toggle.click();
      await wait(400);

      toggle.click();
      await settleOpen();
      const once = count();
      // 開閉を 4 回重ねて (開いたまま) 終える。動きは 1 組のまま。
      for (let i = 0; i < 4; i++) {
        toggle.click();
        await settleOpen();
      }
      const mashed = count();

      await wait(60);
      toggle.click(); // 開く途中で閉じる (開く動きは 200ms)
      // 開く動きはその姿のまま止まり、薄くするのは CSS の transition (動いている)。
      const animations = panel
        .getAnimations({ subtree: true })
        .filter((animation) => !(animation instanceof CSSTransition));
      const held =
        animations.length > 0 &&
        animations.every((animation) => animation.playState === "paused");
      const drawnRightAway = getComputedStyle(panel).display !== "none";
      await wait(500);
      return {
        once,
        mashed,
        held,
        drawnRightAway,
        goneLater: getComputedStyle(panel).display === "none",
        left: count(),
      };
    }, MENU);

    expect(result.once).toBeGreaterThan(0);
    expect(result.mashed).toBe(result.once);
    expect(result.held).toBe(true);
    expect(result.drawnRightAway).toBe(true);
    expect(result.goneLater).toBe(true);
    expect(result.left).toBe(0);
  });

  test("ダイアログは枠と十字を持ち、開くたびに現れて、閉じるのは即時", async ({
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

    // メニューと同じ枠の部品を使うダイアログでは、十字と枠の中心がそろう。
    const aligned = await dialog
      .locator(":scope > svg.frame")
      .evaluate((svg) => {
        const top = svg.querySelector<SVGLineElement>("[data-side=top]");
        const cross = svg.querySelector<SVGPathElement>(
          "[data-corner=top-left]"
        );
        const d = cross?.getAttribute("d") ?? "";
        // "M{x-6.5} {y}H{x+6.5}M{x} {y-6.5}V{y+6.5}" の y と、上の線の y を比べる。
        const y = Number(/^M[-\d.]+ ([-\d.]+)H/.exec(d)?.[1]);
        return y === Number(top?.getAttribute("y1"));
      });
    expect(aligned).toBe(true);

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
    const frame = page.locator(`${MENU} > svg.frame`);
    await expect(frame.locator(".frame-line")).toHaveCount(4);
    await expect(frame.locator(".frame-cross")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await openEditor(page);
    await openAccountMenu(page);
    await page.locator("#login").click();
    await expect(page.locator("#login-consent")).toBeVisible();
    expect(await animationCount(page, "#login-consent")).toBe(0);
  });
});
