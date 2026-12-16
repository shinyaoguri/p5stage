/**
 * 帯の「共有」(#711 / ADR 0110 決定 2)。エディタと作品ページで同じ部品。
 *
 * 公開範囲・URL をコピー・別の窓で見る・スタジオへ出す・ライブ (#691 / ADR 0108) と
 * リアクションの受け付けを 1 つの入口にまとめる。確かめるのは次のこと。
 *
 * - エディタ: 保存前は案内だけで、保存すると使える。ライブ中は顔がライブの印になる
 * - 作品ページ: 公開範囲と「派生を作る」は作者にだけ出る。変えたらページの札も変わる
 * - 狭い幅・低い画面でもパネルが画面の中に収まる
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  confirmDialog,
  login,
  openEditor,
  openShareMenu,
  saveNewSketch,
  saveButton,
  startLive,
  switchVisibility,
  toasts,
} from "./helpers";

/** 種の作品 (e2e/seed.sql)。ログインする人の作品ではない。 */
const FOREIGN_PATH = "/@e2e-author/E2EPublicSketch0";

function shareToggle(page: Page) {
  return page.locator("#share-toggle");
}

function shareMenu(page: Page) {
  return page.locator("#share-menu");
}

/** 作品ページがログイン状態を引き終えるまで待つ。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

test.describe("エディタの「共有」", () => {
  test("保存前は案内だけを出し、そこから保存すると使えるようになる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await expect(shareToggle(page)).toHaveAttribute(
      "aria-label",
      "共有 (まだ保存していません)"
    );

    await openShareMenu(page);
    await expect(page.locator("#share-unsaved")).toContainText(
      "まだ保存していません"
    );
    for (const id of [
      "share-visibility-public",
      "share-copy-url",
      "share-open-page",
      "share-live",
      "share-live-status",
    ]) {
      await expect(page.locator(`#${id}`), id).toBeHidden();
    }
    // スタジオへ出すのは保存前でもできる (ダイアログが保存まで受け持つ — ADR 0059)。
    await expect(shareMenu(page).locator("#studio-submit")).toBeVisible();

    await page.locator("#share-save").click();
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await openShareMenu(page);
    await expect(page.locator("#share-unsaved")).toBeHidden();
    await expect(page.locator("#share-copy-url")).toBeVisible();
  });

  test("限定公開で保存すると鍵が付き、ライブにならない理由を言う", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-共有-限定公開", "unlisted");
    // ライブではないので、顔は共有のアイコン (ライブの印は出ない)。
    await expect(page.locator("#broadcast-status")).toBeHidden();
    await expect(shareToggle(page).locator(".share-lock")).toBeVisible();
    await expect(shareToggle(page)).toHaveAttribute(
      "aria-label",
      "共有 (限定公開)"
    );

    await openShareMenu(page);
    await expect(page.locator("#share-visibility-unlisted")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.locator("#share-visibility-note")).toContainText(
      "URL を知っている人"
    );
    await expect(page.locator("#share-live-status")).toHaveText(
      /^限定公開なのでライブにできません/
    );
    // ライブを始める項目は押せない印が付く (押しても始まらないことは live-presence.spec.ts)。
    const live = shareMenu(page).locator("#share-live");
    await expect(live).toContainText("ライブを始める");
    await expect(live).toHaveAttribute("aria-disabled", "true");
    // ライブの状態の 1 行は開閉ボタンの説明にもなる (色だけに頼らない)。
    await expect(shareToggle(page)).toHaveAttribute(
      "aria-describedby",
      "share-live-status"
    );
    // 作品ページは login を含まない恒久リンクを別のタブ・窓で開く。
    const open = shareMenu(page).locator("#share-open-page");
    await expect(open).toHaveAttribute("href", `/s/${id}`);
    await expect(open).toHaveAttribute("target", "_blank");
    // ライブにならない作品では、リアクションの受け付けは出さない。
    await expect(shareMenu(page).locator("#reactions-toggle")).toBeHidden();
  });

  test("公開範囲は確かめてから変わる。やめれば変わらない", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "e2e-共有-やめる", "unlisted");

    await openShareMenu(page);
    await page.locator("#share-visibility-public").click();
    // 操作の確認中にも節は開いたまま。
    await expect(shareMenu(page)).toBeVisible();
    await expect(confirmDialog(page)).toContainText("公開にしますか");
    await answerConfirm(page, "やめる");
    await openShareMenu(page);
    await expect(page.locator("#share-visibility-unlisted")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // 選ばれている側を押し直しても、何も尋ねない。
    await page.locator("#share-visibility-unlisted").click();
    await expect(confirmDialog(page)).toHaveCount(0);
  });

  test("URL をコピーすると、作品ページの恒久リンクがクリップボードに入る", async ({
    page,
  }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-共有-コピー", "unlisted");

    await openShareMenu(page);
    await shareMenu(page).locator("#share-copy-url").click();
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
    await saveNewSketch(page, "e2e-共有-ライブ", "public");
    // 保存しただけでは始まらない (#691 / ADR 0108)。顔は共有のアイコンのまま。
    await expect(page.locator("#broadcast-status")).toBeHidden();
    await openShareMenu(page);
    await expect(page.locator("#share-live-status")).toHaveText(
      /^ライブしていません/
    );
    const live = shareMenu(page).locator("#share-live");
    await expect(live).toContainText("ライブを始める");
    await expect(live).toHaveAttribute("aria-disabled", "false");
    // ライブでない間は、リアクションの受け付けは出さない。
    await expect(shareMenu(page).locator("#reactions-toggle")).toBeHidden();
    await page.keyboard.press("Escape");

    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    await expect(page.locator("#broadcast-status")).toBeVisible();

    await openShareMenu(page);
    await expect(live).toContainText("ライブを終える");
    await expect(page.locator("#share-live-status")).toHaveText(/^ライブ中 — /);
    // ライブ中は、受け付けの切り替えが末尾に出る。押してもメニューは閉じない。
    const reactions = shareMenu(page).locator("#reactions-toggle");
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
    await expect(shareMenu(page)).toBeVisible();
    await expect(reactions).toBeFocused();
    release();
    await expect(reactions).toHaveAttribute("aria-pressed", "true");
    await expect(reactions).not.toHaveAttribute("aria-disabled", "true");
    await expect(shareMenu(page)).toBeVisible();
    await page.unroute("**/live/reactions");

    // 別の窓で見る。開いた窓は閲覧者として繋がり、作者の印に人数が出る。
    const [viewer] = await Promise.all([
      page.waitForEvent("popup"),
      shareMenu(page).locator("#share-open-page").click(),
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
    await saveNewSketch(page, "e2e-共有-切り替え", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);

    await switchVisibility(page, "unlisted");
    await expect(page.locator("#broadcast-status")).toBeHidden();
    await openShareMenu(page);
    await expect(page.locator("#share-live-status")).toHaveText(
      /^限定公開なので/
    );
    await expect(shareMenu(page).locator("#reactions-toggle")).toBeHidden();
    // 選択ごと取り消されるので、項目は「始める」に戻って押せなくなる。
    const live = shareMenu(page).locator("#share-live");
    await expect(live).toContainText("ライブを始める");
    await expect(live).toHaveAttribute("aria-disabled", "true");
  });

  test("キーボードだけで開き、公開範囲まで進み、Esc で閉じて戻れる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "e2e-共有-キーボード", "unlisted");
    await shareToggle(page).focus();
    await page.keyboard.press("Enter");
    await expect(shareMenu(page)).toBeVisible();
    await expect(page.locator("#share-visibility-unlisted")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#share-visibility-public")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(shareMenu(page)).toBeHidden();
    await expect(page.locator("#inspect-open")).toBeFocused();
  });

  /** パネルの箱が画面の中に収まり、末尾の項目まで (流せば) 届く。 */
  async function expectPanelFits(page: Page, last: string): Promise<void> {
    await openShareMenu(page);
    const view = page.viewportSize();
    if (view === null) throw new Error("画面の大きさが読めません");
    await expect
      .poll(async () => {
        const box = await (
          (await page.locator("#inspector").count())
            ? page.locator("#inspector")
            : shareMenu(page)
        ).boundingBox();
        if (box === null) return "描かれていません";
        return box.x >= 0 &&
          box.x + box.width <= view.width &&
          box.y + box.height <= view.height
          ? "収まる"
          : JSON.stringify(box);
      })
      .toBe("収まる");
    // 独立した開閉ボタンがないエディタでも、パネル内から Esc を押す。
    if (await page.locator("#inspector").count())
      await shareToggle(page).focus();
    await page
      .locator(last)
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(page.locator(last)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(shareMenu(page)).toBeHidden();
  }

  test("狭い幅・横向きの低い画面でも、パネルは画面の中に収まる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-共有-狭い幅", "public");
    const sizes = [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 640, height: 320 },
    ];
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expectPanelFits(page, "#share-live-status");
    }
    await page.goto(`/s/${id}`);
    await settled(page);
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expectPanelFits(page, "#sketch-copy-button");
    }
  });
});

test.describe("作品ページの「共有」", () => {
  test("未ログインと作者以外には URL をコピーだけが出る", async ({ page }) => {
    for (const signedIn of [false, true]) {
      if (signedIn) {
        await openEditor(page);
        await login(page);
      }
      await page.goto(FOREIGN_PATH);
      await settled(page);
      await expect(shareToggle(page)).toHaveAttribute("aria-label", "共有");
      await openShareMenu(page);
      await expect(page.locator("#share-copy-url")).toBeVisible();
      await expect(shareMenu(page).locator(".menu-item:visible")).toHaveCount(
        1
      );
      await expect(page.locator("#share-visibility-public")).toBeHidden();
      await expect(page.locator("#share-visibility-note")).toBeHidden();
    }
    // 作者以外の派生は、帯の主な操作のまま。
    await expect(page.locator(".sketch-bar #sketch-fork-button")).toBeVisible();
  });

  test("作者は作品ページで公開範囲を変えられ、札とドロワーがその場で変わる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-共有-作品ページ", "unlisted");
    await page.goto(`/s/${id}`);
    await settled(page);
    const chip = page.locator(".sketch-bar .sketch-unlisted");
    await expect(chip).toBeVisible();
    await expect(shareToggle(page)).toHaveAttribute(
      "aria-label",
      "共有 (限定公開)"
    );

    expect(await switchVisibility(page, "public")).toContain("公開にしますか");
    await expect(
      toasts(page, "success").filter({ hasText: /^公開にしました$/ })
    ).toBeVisible();
    // 知らせは右上に出る (左上は過去の版・凍結の札の場所)。
    const toast = await page.locator("#toast-container").boundingBox();
    expect(toast?.x ?? 0).toBeGreaterThan(640);
    await expect(chip).toBeHidden();
    await expect(page.locator("[data-fact='visibility']")).toHaveText("公開");
    const saved = await page.request
      .get(`/api/sketches/${id}`)
      .then((r) => r.json() as Promise<{ sketch: { visibility: string } }>);
    expect(saved.sketch.visibility).toBe("public");

    // 派生のダイアログは、変えた後の公開範囲で話す。
    await openShareMenu(page);
    await page.locator("#sketch-copy-button").click();
    const dialog = page.locator("#fork-dialog");
    await expect(
      dialog.getByRole("radio", { name: "公開", exact: true })
    ).toBeChecked();
    await page.keyboard.press("Escape");
    await switchVisibility(page, "unlisted");
    await expect(chip).toBeVisible();
    await openShareMenu(page);
    await page.locator("#sketch-copy-button").click();
    await expect(page.locator("#fork-dialog")).toHaveCount(1);
    await expect(dialog.getByRole("radio", { name: "限定公開" })).toBeChecked();
  });

  test("ページの HTML が古くても、今の公開範囲に直す", async ({ page }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "e2e-共有-古いコピー", "unlisted");
    // 変える前に配られた HTML (共有キャッシュに最大 60 秒残る) を、変えた後に開く。
    const stale = await page.request.get(`/@e2e-user/${id}`);
    const html = await stale.text();
    expect(
      (
        await page.request.patch(`/api/sketches/${id}`, {
          headers: { Origin: new URL(page.url()).origin },
          data: { visibility: "public" },
        })
      ).status()
    ).toBe(200);
    await page.route(`**/@e2e-user/${id}`, (route) =>
      route.fulfill({ contentType: "text/html", body: html })
    );
    await page.goto(`/@e2e-user/${id}`);
    await settled(page);
    await expect(shareToggle(page)).toHaveAttribute(
      "aria-label",
      "共有 (公開)"
    );
    await expect(page.locator(".sketch-bar .sketch-unlisted")).toBeHidden();
  });
});
