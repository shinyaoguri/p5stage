/**
 * 操作列のアイコンボタン (#41 の 2) の回帰テスト。
 *
 * **アイコンだけのボタンは、名前を付け忘れても見た目には出ない。** 押せば動くので
 * 手で触っても気付けず、気付くのは支援技術で使う人だけになる。組み立てを
 * `makeToolbarButton()` に寄せた意味がここにあるので、名前が付いていることを
 * 実物の DOM で見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  accountMenuToggle,
  assetsDrawer,
  expectGeneration,
  login,
  openAccountMenu,
  openEditor,
  openSettings,
  openWorkMenu,
  settingsDrawer,
  toasts,
  typeIntoEditor,
  warningIndicator,
} from "./helpers";

/** 操作列に出ているアイコンボタン。 */
function toolbarButtons(page: Page) {
  return page.locator(".chrome .toolbar-btn:visible");
}

test.describe("操作列", () => {
  test("アイコンボタンはすべて名前を持つ", async ({ page }) => {
    await openEditor(page);

    const buttons = toolbarButtons(page);
    // 出るのは 保存 / 表示モード (「コード」と「分ける」の 2 つ — #312 → ADR 0099
    // 決定 4) / 作品について (槽 7 — ADR 0099 決定 1) / 共有 (保存前も薄く出す — ADR 0110
    // 決定 2) / 全画面 / メニュー の 7 つだけ。
    // 作品の道具は中央の作品メニューへ (#87 の段階 3)、設定は右端のメニューの中へ移した
    // (段階 5)。切り替え (ADR 0031 / 0032) は書いている最中に押す口なのでここに置く。
    await expect(buttons).toHaveCount(7);

    for (const button of await buttons.all()) {
      const label = await button.getAttribute("aria-label");
      expect(label ?? "").not.toBe("");
      // ホバーで読める説明も要る (マウスだけの人はここしか手掛かりが無い)。保存だけは
      // 名前の後に状態と下書きの退避を続ける (ADR 0099 決定 6)。
      const title = (await button.getAttribute("title")) ?? "";
      if ((await button.getAttribute("id")) === "save") {
        expect(title.startsWith(`${label} — `)).toBe(true);
      } else {
        expect(title).toBe(label);
      }
      // 絵そのものは読み上げから外す (名前は aria-label が持つ)。
      await expect(button.locator(":scope > svg")).toHaveAttribute(
        "aria-hidden",
        "true"
      );
    }
  });

  test("並びは 保存状態 │ 表示モード │ 作品について・共有・全画面・メニュー で、群の間は広く空く (#314 / ADR 0110)", async ({
    page,
  }) => {
    await openEditor(page);

    // 器の並び (DOM 順)。中身が無い器も順番は持つ。
    const order = await page
      .locator(".chrome > *")
      .evaluateAll((hosts) => hosts.map((host) => host.id));
    expect(order).toEqual([
      "warning-controls",
      "save-controls",
      "view-mode-controls",
      "sketch-info-controls",
      "share-controls",
      "fullscreen-controls",
      "account",
    ]);

    // 群の中の隙間 (全画面 → メニュー) より、群の間 (保存 → 表示モード、
    // 表示モード → 作品について) の方が広い。
    const box = async (selector: string) => {
      const found = await page.locator(selector).boundingBox();
      if (found === null) throw new Error(`${selector} が描かれていません`);
      return found;
    };
    const save = await box("#save");
    const viewMode = await box("#view-mode-controls");
    const info = await box("#sketch-info-toggle");
    const share = await box("#share-toggle");
    const fullscreen = await box("#fullscreen");
    const account = await box("#account");
    const within = account.x - (fullscreen.x + fullscreen.width);
    expect(share.x - (info.x + info.width)).toBe(within);
    expect(fullscreen.x - (share.x + share.width)).toBe(within);
    expect(viewMode.x - (save.x + save.width)).toBeGreaterThan(within);
    expect(info.x - (viewMode.x + viewMode.width)).toBeGreaterThan(within);
  });

  test("直すまで続く条件は警告アイコンに残り、押すと読み直せる", async ({
    page,
  }) => {
    await openEditor(page);
    // 条件が無いうちは影も形も無い。
    await expect(warningIndicator(page)).toBeHidden();

    // 読めない作品を開く。開けなかったことに気付かないまま書き続けると、手元の
    // 中身で上書きしてしまう — **直すまで続く条件**として出しっぱなしにする。
    await page.goto("/edit?sketch=AAAAAAAAAAAAAAAA");
    await expectGeneration(page, 1);

    await expect(warningIndicator(page)).toBeVisible();
    await expect(warningIndicator(page)).toHaveAttribute("data-count", "1");
    await expect(warningIndicator(page)).toHaveAttribute(
      "aria-label",
      /ログインが必要です/
    );
    // 出しっぱなしにするものなので、トーストには載せない (#41 の 5 の線引き)。
    await expect(toasts(page, "error")).toHaveCount(0);

    // 打鍵では消えない。消えるのは条件そのものが無くなったときだけ。
    await typeIntoEditor(page, 'console.log("e2e-warned");');
    await expect(warningIndicator(page)).toBeVisible();

    // ホバーで読み切れない文面は、押せばトーストで読み直せる。
    await warningIndicator(page).click();
    await expect(toasts(page, "error")).toContainText("ログインが必要です");
  });

  /**
   * 設定はアカウントメニューの中 (#87 の段階 5)。
   *
   * 操作列に歯車は無く、メニューを開いて初めて出る。**押すとメニューは閉じ**、
   * 開いたドロワーが右上ごと覆う — 閉じるボタンはドロワーの中にある (settings.spec)。
   */
  test("設定はアカウントメニューの中にあり、押すとドロワーが開く", async ({
    page,
  }) => {
    await openEditor(page);

    // 入っている先はメニューの中なので、開くまでは見えない。
    const toggle = page.locator("#settings-toggle");
    await expect(toggle).toBeHidden();

    await openAccountMenu(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // 縦に並ぶ行なので、アイコンだけでなく文字も持つ (アイコンだけの行は見分けが付かない)。
    await expect(toggle.locator(".menu-item-label")).toHaveText(
      "エディタの設定を開く"
    );

    await openSettings(page);

    // ドロワーが開いた = 開くボタンの役目は終わり、メニューは閉じる。
    await expect(toggle).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    // ドロワーの中の閉じるボタンで戻すと、メニューはまた開ける (押す場所は変わっていない)。
    await settingsDrawer(page).locator(".settings-panel-close").click();
    await openAccountMenu(page);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle.locator(".menu-item-label")).toHaveText(
      "エディタの設定を開く"
    );
  });

  /**
   * 全画面 (#87 の段階 1)。
   *
   * 押した先が「入る」と「出る」で入れ替わるボタンなので、**行きと帰りの両方**を
   * 見る。片道だけ通しても、戻れないまま閉じ込める作りに気付けない。
   */
  test("全画面ボタンは押すと入り、もう一度押すと戻る", async ({ page }) => {
    await openEditor(page);

    const button = page.locator("#fullscreen");
    await expect(button).toHaveAttribute("data-fullscreen", "false");
    await expect(button).toHaveAttribute("aria-label", "全画面表示");

    await button.click();
    await expect(button).toHaveAttribute("data-fullscreen", "true");
    // アイコンの向きが変わるだけでは「押すと戻る」ことが読み上げに伝わらない。
    await expect(button).toHaveAttribute("aria-label", "全画面表示を終わる");
    // **押されたままには見せない** (#87 の段階 5)。`is-active` はパネルを開いている印で、
    // 全画面はパネルではない。広がったことは画面全体が示している。
    await expect(button).not.toHaveClass(/is-active/);
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(
      true
    );

    await button.click();
    await expect(button).toHaveAttribute("data-fullscreen", "false");
    await expect(button).toHaveAttribute("aria-label", "全画面表示");
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(
      false
    );
  });

  test("ログインするとアバターに変わり、名前は押すと何が起きるかを言う", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const toggle = accountMenuToggle(page);
    // 文字の login 名は出さない。アバターの画像だけが並ぶ (#41)。
    await expect(toggle.locator("img.account-avatar")).toBeVisible();
    await expect(toggle).toHaveAttribute(
      "aria-label",
      /^メニューを開く \(.+\)$/
    );
    await expect(toggle).toHaveText("");
  });
});

/**
 * 作品メニュー (#87 の段階 3)。
 *
 * 中央のバー (実行ボタンと名前の右) から下りるメニュー。**押せない操作を出したまま
 * にしない**という線引きは、操作列にあった頃と同じでなければならない —
 * 場所を移したときに条件付きの出し入れごと落とすのがいちばん起きやすい壊れ方。
 */
test.describe("スケッチのメニュー", () => {
  test("開くと作品の操作が並ぶ (まだ保存していない作品では置き場への道が出ない)", async ({
    page,
  }) => {
    await openEditor(page);

    const toggle = page.locator("#work-menu-toggle");
    const menu = page.locator("#work-menu");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeHidden();

    await toggle.click();

    await expect(menu).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "スケッチのメニューを閉じる"
    );

    // 新規・開くは先頭の群に入る (#307)。保存前から押せる。
    await expect(menu.locator("#new")).toBeVisible();
    await expect(menu.locator("#adopt")).toBeVisible();
    // この作品の道具も、保存前から押せる。
    await expect(menu.locator("#assets-toggle")).toBeVisible();
    // 置き場 (Gist) はまだ無いので出ない。作品ページへは帯の「共有」から行く
    // (ADR 0110 決定 2) ので、作品メニューには無い。
    await expect(menu.locator("#gist-link")).toBeHidden();
    await expect(menu.locator("#page-link")).toHaveCount(0);
    // 作品について・公開範囲・削除・自分のページは作品メニューに無い。公開範囲は帯の「共有」、
    // 作品について・削除は「作品について」のドロワー、自分のページは右端のメニューにある (ADR 0099 決定 6)。
    for (const id of [
      "sketch-info-open",
      "visibility",
      "delete-sketch",
      "my-page",
    ]) {
      await expect(menu.locator(`#${id}`)).toHaveCount(0);
    }
    // 出るものが後ろに無いので、その手前の区切りも出ない (線だけが残らない)。
    // 新規・開くと今の作品の操作の間の区切りは残る。
    await expect(menu.locator(".menu-separator:visible")).toHaveCount(1);
  });

  test("新規・開くはスケッチのメニューにあり、アカウントメニューには無い (#307)", async ({
    page,
  }) => {
    await openEditor(page);
    const work = page.locator("#work-menu");
    const account = page.locator("#account-menu");

    // 未ログイン。
    await openAccountMenu(page);
    await expect(account.locator("#new")).toHaveCount(0);
    await expect(account.locator("#adopt")).toHaveCount(0);
    await expect(work.locator("#new")).toHaveCount(1);
    await expect(work.locator("#adopt")).toHaveCount(1);

    // ログイン中も同じ。
    await login(page);
    await openAccountMenu(page);
    await expect(account.locator("#new")).toHaveCount(0);
    await expect(account.locator("#adopt")).toHaveCount(0);
    // アカウントメニューに残る足し物は設定だけ。
    await expect(account.locator("#settings-toggle")).toBeVisible();
  });

  test("自分のページは右端のメニューのアカウントの節にあり、ログイン中だけ出る (ADR 0099 決定 6)", async ({
    page,
  }) => {
    await openEditor(page);
    // ログイン状態を引き終えてから見る (引く前は誰でも隠れている)。
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();
    const mine = page
      .locator("#account-menu .menu-item")
      .filter({ hasText: "自分のページ" });
    await openAccountMenu(page);
    await expect(mine).toBeHidden();

    await login(page);
    await openAccountMenu(page);
    await expect(mine).toBeVisible();
    await expect(mine).toHaveAttribute("href", `/@${FAKE_VIEWER.login}`);
  });

  test("項目を押すと閉じる (開いたパネルに重ならない)", async ({ page }) => {
    await openEditor(page);
    await openWorkMenu(page);

    await page.locator("#assets-toggle").click();

    await expect(assetsDrawer(page)).toBeVisible();
    await expect(page.locator("#work-menu")).toBeHidden();
  });

  test("作品については帯のアイコンで、押すと開き、閉じたらフォーカスが戻る (ADR 0099 決定 1)", async ({
    page,
  }) => {
    await openEditor(page);
    // 作品ページと同じ id・名前で、文字は持たない (並びは上の「並び」のテスト)。
    const toggle = page.locator(".editor-bar .chrome #sketch-info-toggle");
    await expect(toggle).toHaveAttribute("aria-label", "作品について");
    await expect(toggle).toHaveText("");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();
    const drawer = page.locator("#sketch-info");
    await expect(drawer).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveClass(/\bis-active\b/);

    // 閉じるボタン (×) でも閉じ、フォーカスは開いたボタンへ戻る。
    await drawer.locator(".sketch-drawer-close").click();
    await expect(drawer).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
  });

  test("Escape で閉じ、フォーカスが開閉ボタンへ戻る", async ({ page }) => {
    await openEditor(page);
    await openWorkMenu(page);

    await page.keyboard.press("Escape");

    await expect(page.locator("#work-menu")).toBeHidden();
    // 閉じた先で行き場を失わない (キーボードだけで使う人はここが頼り)。
    await expect(page.locator("#work-menu-toggle")).toBeFocused();
  });
});

/**
 * アカウントメニュー。
 *
 * **アバターは押しても壊れない場所**でなければならない。以前はこのボタン自身が
 * ログアウトを兼ねていて、押した瞬間にセッションが切れていた (#56)。
 * ここが落ちたら、その事故が戻っている。
 */
test.describe("アカウントメニュー", () => {
  test("アバターを押すとメニューが開く (押しただけではログアウトしない)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    const toggle = accountMenuToggle(page);
    const menu = page.locator("#account-menu");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeHidden();

    await toggle.click();

    await expect(menu).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveClass(/is-active/);
    // 押しただけではログインしたまま (ここが #56 の事故)。
    await expect(page.locator("#login")).toBeHidden();
    // アイコンだけでは分からない「誰としてログインしているか」を文字で読める。
    await expect(menu).toContainText(FAKE_VIEWER.login);
    // ログアウトのボタンはこの中にある。
    await expect(menu.locator("#logout")).toBeVisible();
  });

  test("Escape で閉じ、フォーカスがアバターへ戻る", async ({ page }) => {
    await openEditor(page);
    await login(page);

    const toggle = accountMenuToggle(page);
    await toggle.click();
    await expect(page.locator("#account-menu")).toBeVisible();

    await page.keyboard.press("Escape");

    await expect(page.locator("#account-menu")).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // 閉じた先で行き場を失わない (キーボードだけで使う人はここが頼り)。
    await expect(toggle).toBeFocused();
  });

  test("メニューの外を押すと閉じる", async ({ page }) => {
    await openEditor(page);
    await login(page);

    await accountMenuToggle(page).click();
    await expect(page.locator("#account-menu")).toBeVisible();

    // スケッチの領域 (メニューの外) を押す。実行面は帯の下にも敷かれているので
    // (ADR 0097)、帯にもエディタにも掛からない左の縁を押す。
    await page.locator("#stage").click({ position: { x: 10, y: 400 } });

    await expect(page.locator("#account-menu")).toBeHidden();
    // 外を押しただけでログアウトはしない。
    await expect(accountMenuToggle(page)).toBeVisible();
  });
});
