/**
 * エディタの帯の槽 5「見せる」(ADR 0099 決定 3)。
 *
 * 保存済みの作品なら公開範囲を問わず出る。顔はライブ中ならライブの印、それ以外は控えめな
 * アイコン。メニューに 今の状態の 1 行 / ライブを始める・終える (#691 / ADR 0108 —
 * ライブは保存しただけでは始まらない。限定公開・凍結では押せない) / 見ている人の画面を
 * 開く / URL をコピー / リアクションの受け付け (ライブ中だけ) が並ぶ。作品メニューの
 * 「作品ページを開く」はここへ移った。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  closeSketchInfo,
  login,
  openEditor,
  openSketchInfo,
  openWorkMenu,
  saveNewSketch,
  startLive,
  toasts,
} from "./helpers";

function showControls(page: Page) {
  return page.locator("#show-controls");
}

function showToggle(page: Page) {
  return page.locator("#show-toggle");
}

function showMenu(page: Page) {
  return page.locator("#show-menu");
}

async function openShowMenu(page: Page): Promise<void> {
  await showToggle(page).click();
  await expect(showMenu(page)).toBeVisible();
}

test.describe("見せる", () => {
  test("保存前は出ず、限定公開で保存すると出て、ライブにならない理由を言う", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await expect(showControls(page)).toBeHidden();

    const id = await saveNewSketch(page, "e2e-見せる-限定公開", "unlisted");
    await expect(showControls(page)).toBeVisible();
    // ライブではないので、顔は控えめなアイコン (ライブの印は出ない)。
    await expect(page.locator("#broadcast-status")).toBeHidden();
    await expect(showToggle(page)).toHaveAttribute("aria-label", /^見せる/);

    await openShowMenu(page);
    const status = page.locator("#show-status");
    await expect(status).toHaveText(/^限定公開なのでライブにできません/);
    // ライブを始める項目は押せない印が付く (押しても始まらないことは live-presence.spec.ts)。
    const live = showMenu(page).locator("#show-live");
    await expect(live).toContainText("ライブを始める");
    await expect(live).toHaveAttribute("aria-disabled", "true");
    // 状態の 1 行は開閉ボタンの説明にもなる (色だけに頼らない)。
    await expect(showToggle(page)).toHaveAttribute(
      "aria-describedby",
      "show-status"
    );
    // 作品ページは login を含まない恒久リンクを別のタブ・窓で開く。
    const open = showMenu(page).locator("#show-open-page");
    await expect(open).toHaveAttribute("href", `/s/${id}`);
    await expect(open).toHaveAttribute("target", "_blank");
    // ライブにならない作品では、リアクションの受け付けは出さない。
    await expect(showMenu(page).locator("#reactions-toggle")).toBeHidden();

    // 作品メニューには「作品ページを開く」がもう無い。
    await page.keyboard.press("Escape");
    await openWorkMenu(page);
    await expect(page.locator("#work-menu #page-link")).toHaveCount(0);
  });

  test("URL をコピーすると、作品ページの恒久リンクがクリップボードに入る", async ({
    page,
  }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-見せる-コピー", "unlisted");

    await openShowMenu(page);
    await showMenu(page).locator("#show-copy-url").click();
    await expect(
      toasts(page, "success").filter({ hasText: "URL をコピーしました" })
    ).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(copied).pathname).toBe(`/s/${id}`);
  });

  test("公開で保存しただけではライブにならず、始めるとライブの印が顔になり、開いた作品ページもライブで追従する", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "e2e-見せる-ライブ", "public");
    // 保存しただけでは始まらない (#691 / ADR 0108)。顔は控えめなアイコンのまま。
    await expect(page.locator("#broadcast-status")).toBeHidden();
    await openShowMenu(page);
    await expect(page.locator("#show-status")).toHaveText(
      /^ライブしていません/
    );
    const live = showMenu(page).locator("#show-live");
    await expect(live).toContainText("ライブを始める");
    await expect(live).toHaveAttribute("aria-disabled", "false");
    // ライブでない間は、リアクションの受け付けは出さない。
    await expect(showMenu(page).locator("#reactions-toggle")).toBeHidden();
    await page.keyboard.press("Escape");

    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    await expect(page.locator("#broadcast-status")).toBeVisible();

    await openShowMenu(page);
    await expect(live).toContainText("ライブを終える");
    await expect(page.locator("#show-status")).toHaveText(/^ライブ中 — /);
    // ライブ中は、受け付けの切り替えが末尾に出る。押してもメニューは閉じない。
    const reactions = showMenu(page).locator("#reactions-toggle");
    await expect(reactions).toBeVisible();
    await expect(reactions).toHaveAttribute("aria-pressed", "false");
    // 切り替えの通信が返るまで項目は押せない。そのあいだもフォーカスを手放さず、
    // メニューは開いたまま (無効にしてフォーカスが外れると、メニューが閉じていた)。
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/live/reactions", async (route) => {
      await held;
      await route.continue();
    });
    await reactions.click();
    await expect(reactions).toHaveAttribute("aria-disabled", "true");
    await page.waitForTimeout(300);
    await expect(showMenu(page)).toBeVisible();
    await expect(reactions).toBeFocused();
    release();
    await expect(reactions).toHaveAttribute("aria-pressed", "true");
    await expect(reactions).not.toHaveAttribute("aria-disabled", "true");
    await expect(showMenu(page)).toBeVisible();
    await page.unroute("**/live/reactions");

    // 見ている人の画面を開く。開いた窓は閲覧者として繋がり、作者の印に人数が出る。
    const [viewer] = await Promise.all([
      page.waitForEvent("popup"),
      showMenu(page).locator("#show-open-page").click(),
    ]);
    await expect(viewer.locator(".sketch-page")).toHaveAttribute(
      "data-live-state",
      "live"
    );
    await expect(page.locator("#broadcast-status")).toHaveAttribute(
      "data-viewers",
      "1"
    );
    await viewer.close();
  });

  test("限定公開にするとライブが終わり、理由の 1 行に変わる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "e2e-見せる-切り替え", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);

    await openSketchInfo(page);
    await page.locator("#sketch-visibility-change").click();
    await answerConfirm(page, "限定公開にする");
    await closeSketchInfo(page);

    await expect(page.locator("#broadcast-status")).toBeHidden();
    await openShowMenu(page);
    await expect(page.locator("#show-status")).toHaveText(/^限定公開なので/);
    await expect(showMenu(page).locator("#reactions-toggle")).toBeHidden();
    // 選択ごと取り消されるので、項目は「始める」に戻って押せなくなる。
    await expect(showMenu(page).locator("#show-live")).toContainText(
      "ライブを始める"
    );
    await expect(showMenu(page).locator("#show-live")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });
});
