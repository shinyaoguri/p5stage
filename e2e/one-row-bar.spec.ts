/**
 * 帯を幅によらず 1 段にする (#714 / ADR 0110 決定 1・5) の回帰テスト。
 *
 * - 左 (この画面の操作) と右 (共通の操作) の 2 群。共通の操作は両画面で右端から同じ位置にあり、
 *   幅が足りなくても縮まない
 * - 狭い幅 (48rem 未満) では作品の名前・題を作品の左下の札に下ろし、コード・分ける・全画面を
 *   「表示」のメニュー 1 つにまとめる
 * - 広い幅 (1000px 以上) では、情報・共有・コードに文字を添える
 *
 * 帯の各部品の寸法 (大きさ・余白) は個別の spec (layout / toolbar / sketch-page) が見る。
 * ここで見るのは、どの幅・どの状態でも帯が 1 段に収まり、押せるものが重ならないこと。
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import { WEB_ORIGIN } from "./origins";
import {
  expectGeneration,
  login,
  openEditor,
  saveNewSketch,
  startLive,
  typeIntoEditor,
  waitForSeal,
  warningIndicator,
} from "./helpers";

/** #714 の確認項目の幅。844×390 は横向きのスマホ (広い幅の並びで、高さが低い)。 */
const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
  { width: 1120, height: 800 },
] as const;

/** 種の公開作品 (e2e/seed.sql)。 */
const AUTHOR = "e2e-author";
const PUBLIC_ID = "E2EPublicSketch0";

/** 改行せずに帯を圧迫する長さの題。 */
const LONG_TITLE =
  "真夜中の水面に落ちた光をなぞり続けるためのドローイング 第12番 (長い題の確かめ)";

/** 共通の操作。表示モードは広い幅では「コード」、狭い幅では「表示」のメニュー。 */
const COMMON = [
  ["info", "#sketch-info-toggle"],
  ["share", "#share-toggle"],
  ["view", "#view-code, #view-menu-toggle"],
  ["menu", "#account-menu-toggle"],
] as const;

interface BarLayout {
  /** 画面からはみ出している部品。 */
  readonly outside: readonly string[];
  /** 帯の段で重なっている部品の組。 */
  readonly overlaps: readonly string[];
  /** 帯の段より下に落ちた部品 (2 段目に回ったもの。左下の札は除く)。 */
  readonly wrapped: readonly string[];
  /** 共通の操作の、画面の右端からの距離。 */
  readonly common: Readonly<Record<string, number>>;
  readonly barHeight: number;
}

/** 帯を測る。`selector` は `.editor-bar` か `.sketch-bar`。 */
function measureBar(page: Page, selector: string): Promise<BarLayout> {
  return page.evaluate(
    ({ selector, common }) => {
      const bar = document.querySelector(selector);
      if (bar === null) throw new Error(`${selector} がありません`);
      const barRect = bar.getBoundingClientRect();
      const name = (element: Element) =>
        element.id === "" ? element.className.toString() : `#${element.id}`;
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          getComputedStyle(element).visibility !== "hidden"
        );
      };
      // 押せるもの・読むもの。開いたパネルの中と、部品の中の子は数えない。
      const parts = [
        ...bar.querySelectorAll(
          "a, button, input, h1, .sketch-like, .sketch-broadcast, .sketch-unlisted"
        ),
      ].filter(
        (element) =>
          visible(element) &&
          element.closest("[popover], .menu-panel") === null &&
          element.parentElement?.closest("a, button") == null
      );
      // 左下へ下ろした札 (名前の入力欄・名札) は帯の段の外にあってよい。
      const inCard = (element: Element) =>
        element.matches("#project-name") ||
        element.closest(".sketch-bar-work") !== null;
      const row = parts.filter((element) => !inCard(element));

      const outside = parts
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.left < -0.5 ||
            rect.right > window.innerWidth + 0.5 ||
            rect.top < -0.5 ||
            rect.bottom > window.innerHeight + 0.5
          );
        })
        .map(name);
      const wrapped = row
        .filter(
          (element) =>
            element.getBoundingClientRect().bottom > barRect.bottom + 0.5
        )
        .map(name);
      const overlaps: string[] = [];
      for (let a = 0; a < parts.length; a += 1) {
        for (let b = a + 1; b < parts.length; b += 1) {
          // 入れ子 (いいねの器と、JS が差し込むいいねのボタン) は重なりに数えない。
          if (parts[a].contains(parts[b]) || parts[b].contains(parts[a]))
            continue;
          const first = parts[a].getBoundingClientRect();
          const second = parts[b].getBoundingClientRect();
          if (
            first.left < second.right - 0.5 &&
            second.left < first.right - 0.5 &&
            first.top < second.bottom - 0.5 &&
            second.top < first.bottom - 0.5
          ) {
            overlaps.push(`${name(parts[a])} × ${name(parts[b])}`);
          }
        }
      }
      const commonRight: Record<string, number> = {};
      for (const [key, query] of common) {
        const element = [...bar.querySelectorAll(query)].find(visible);
        if (element === undefined) continue;
        commonRight[key] = Math.round(
          window.innerWidth - element.getBoundingClientRect().right
        );
      }
      return {
        outside,
        overlaps,
        wrapped,
        common: commonRight,
        barHeight: barRect.height,
      };
    },
    { selector, common: COMMON }
  );
}

/** どの幅でも 1 段に収まり、はみ出しも重なりも無いこと。幅ごとの共通の操作の位置を返す。 */
async function expectOneRow(
  page: Page,
  selector: string,
  state: string
): Promise<Map<number, BarLayout["common"]>> {
  const positions = new Map<number, BarLayout["common"]>();
  // 表示モードと共有は JS が組み立てる。揃ってから測る。
  await expect(page.locator(`${selector} #view-menu-toggle`)).toBeAttached();
  await expect(page.locator(`${selector} #share-toggle`)).toBeAttached();
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    const label = `${state} ${viewport.width}×${viewport.height}`;
    // 幅の切り替えで帯が組み直されてから測る (メディアクエリは同期に効くが、念のため 1 フレーム)。
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve))
    );
    const layout = await measureBar(page, selector);
    expect(layout.barHeight, `${label} の帯の高さ`).toBe(44);
    expect(layout.outside, `${label} ではみ出す部品`).toEqual([]);
    expect(layout.overlaps, `${label} で重なる部品`).toEqual([]);
    expect(layout.wrapped, `${label} で 2 段目に落ちた部品`).toEqual([]);
    positions.set(viewport.width, layout.common);
  }
  return positions;
}

/** ログインして公開作品を 1 つ保存し、その ID を返す。ログイン済みなら `loggedIn`。 */
async function saveSketch(
  page: Page,
  title: string,
  { loggedIn = false } = {}
): Promise<string> {
  await openEditor(page);
  if (!loggedIn) await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
  );
  return saveNewSketch(page, title, "public");
}

/** 別のブラウザの文脈で作品ページを開いたままにする (閲覧者の人数を足す)。 */
async function openAsViewer(browser: Browser, id: string) {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const viewer = await context.newPage();
  await viewer.goto(`/s/${id}`);
  return context;
}

test.describe("帯は幅によらず 1 段 (#714)", () => {
  test("エディタ: 保存前・保存済み・書き換え中・長い題・警告のどれでも、はみ出さず重ならない", async ({
    page,
  }) => {
    await openEditor(page);
    await expectOneRow(page, ".editor-bar", "保存前");

    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    await saveNewSketch(page, LONG_TITLE, "public");
    await expect(page.locator("#sketch-page-exit")).toBeVisible();
    await expectOneRow(page, ".editor-bar", "保存済み・長い題");

    await typeIntoEditor(page, "// 書き換え");
    await expect(page.locator("#save")).toHaveAttribute(
      "data-save-status",
      "dirty"
    );
    await expectOneRow(page, ".editor-bar", "書き換え中");

    // 読めない作品を開くと、直すまで続く警告が帯に足される。
    await page.goto("/edit?sketch=AAAAAAAAAAAAAAAA");
    await expectGeneration(page, 1);
    await expect(warningIndicator(page)).toBeVisible();
    await expectOneRow(page, ".editor-bar", "警告");
  });

  test("ライブ中で閲覧者の人数が添わっても、両画面ではみ出さず重ならない", async ({
    page,
    browser,
  }) => {
    const id = await saveSketch(page, LONG_TITLE);
    await startLive(page);
    const viewer = await openAsViewer(browser, id);
    try {
      const live = page.locator("#broadcast-status");
      await expect(live).toHaveAttribute("data-viewers", "1");
      await expectOneRow(page, ".editor-bar", "ライブ中のエディタ");

      const sketchPage = await viewer.newPage();
      await sketchPage.goto(`/s/${id}`);
      await expect(sketchPage.locator(".sketch-broadcast")).toBeVisible();
      await expectOneRow(sketchPage, ".sketch-bar", "ライブ中の作品ページ");
    } finally {
      await viewer.close();
    }
  });

  test("作品ページ: 作者・他人・未ログインのどれでも、はみ出さず重ならない", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();
    await expectOneRow(page, ".sketch-bar", "未ログイン");

    await openEditor(page);
    await login(page);
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator("#sketch-fork-button")).toBeVisible();
    await expectOneRow(page, ".sketch-bar", "他人の作品");

    const id = await saveSketch(page, LONG_TITLE, { loggedIn: true });
    // 保存した版は、編集の回の区切りが付くまで作品ページに出ない (ADR 0108)。
    await waitForSeal(page, id);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await expectOneRow(page, ".sketch-bar", "作者");
  });

  test("共通の操作は、両画面で右端から同じ位置に並ぶ", async ({ page }) => {
    const id = await saveSketch(page, "e2e-共通の位置");
    const editor = await expectOneRow(page, ".editor-bar", "エディタ");

    await waitForSeal(page, id);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    const sketchPage = await expectOneRow(page, ".sketch-bar", "作品ページ");

    for (const { width } of VIEWPORTS) {
      const positions = editor.get(width);
      expect(Object.keys(positions ?? {}), `${width}px の共通の操作`).toEqual(
        COMMON.map(([key]) => key)
      );
      expect(sketchPage.get(width), `${width}px の右端からの位置`).toEqual(
        positions
      );
    }
  });
});

test.describe("狭い幅の札と「表示」(#714)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test("エディタの名前は左下の札になり、コードの欄は札の上で終わる。書いている間は帯と一緒に薄くなる", async ({
    page,
  }) => {
    await openEditor(page);
    const name = page.locator("#project-name");
    const card = await name.boundingBox();
    const editor = await page.locator("#editor").boundingBox();
    if (card === null || editor === null)
      throw new Error("名前かエディタが描かれていません");
    // 左下。帯 (44px) の中には無い。
    expect(card.x).toBeLessThan(16);
    expect(card.y + card.height).toBeGreaterThan(844 - 16);
    expect(card.y + card.height).toBeLessThanOrEqual(844);
    // コードの欄は札の上で終わる (最後の行まで札に隠れずに読める)。
    expect(editor.y + editor.height).toBeLessThanOrEqual(card.y);

    // 入力欄は 1 つだけで、札のまま名前を直せる。
    await expect(page.locator("input#project-name")).toHaveCount(1);
    await name.fill("e2e-札で付けた名前");
    await expect(name).toHaveValue("e2e-札で付けた名前");

    // 書き始めると帯と一緒に薄くなる (ADR 0097)。
    await typeIntoEditor(page, "// 書いている");
    await expect(page.locator("html")).toHaveAttribute(
      "data-bar-quiet",
      "true"
    );
    // 薄くなる動き (0.2 秒) を待つ。
    await expect
      .poll(() =>
        name.evaluate((element) => {
          let value = 1;
          for (
            let node: Element | null = element;
            node;
            node = node.parentElement
          ) {
            value *= Number(getComputedStyle(node).opacity);
          }
          return value;
        })
      )
      .toBeLessThan(0.5);
  });

  test("作品ページの題・作者・印は左下の札にまとまる", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    const card = page.locator(".sketch-bar-work");
    const box = await card.boundingBox();
    if (box === null) throw new Error("名札が描かれていません");
    expect(box.x).toBeLessThan(16);
    expect(box.y + box.height).toBeGreaterThan(844 - 16);
    await expect(card.locator("h1")).toHaveText("E2E 公開スケッチ");
    await expect(card.locator(".sketch-author")).toBeVisible();
  });

  test("コード・分ける・全画面は「表示」にまとまり、キーボードだけで開いて切り替えられる", async ({
    page,
  }) => {
    await openEditor(page);
    await expect(page.locator("#view-code")).toBeHidden();
    await expect(page.locator("#view-split")).toBeHidden();
    await expect(page.locator(".editor-bar #fullscreen")).toBeHidden();
    const toggle = page.locator("#view-menu-toggle");
    await expect(toggle).toHaveAccessibleName("表示");

    await toggle.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator("#view-menu");
    await expect(menu).toBeVisible();
    const code = page.locator("#view-menu-code");
    await expect(code).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#view-menu-split")).toHaveAttribute(
      "aria-disabled",
      "false"
    );

    // Tab で項目へ入り、コードを隠す。メニューは閉じ、操作モードになる。
    await page.keyboard.press("Tab");
    await expect(code).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await expect(page.locator("html")).toHaveAttribute("data-interact", "true");

    // 隠している間は「分ける」を押せない。押しても閉じず、何も変わらない。
    await toggle.click();
    await expect(code).toHaveAttribute("aria-pressed", "false");
    const split = page.locator("#view-menu-split");
    await expect(split).toHaveAttribute("aria-disabled", "true");
    // Playwright は `aria-disabled` の要素を押せないものとして待つので、押す動作だけを送る。
    await split.click({ force: true });
    await expect(menu).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-layout",
      "split"
    );

    // Escape で閉じ、フォーカスは「表示」へ戻る。
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(toggle).toBeFocused();
  });
});

test.describe("広い幅の帯 (#714)", () => {
  test("コードを隠している間も「分ける」は同じ位置に残り、押せない", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1120, height: 800 });
    await openEditor(page);
    const split = page.locator("#view-split");
    const before = await split.boundingBox();
    await expect(split).toHaveAttribute("aria-disabled", "false");

    await page.locator("#view-code").click();
    await expect(page.locator("#view-code")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(split).toBeVisible();
    await expect(split).toHaveAttribute("aria-disabled", "true");
    expect(await split.boundingBox()).toEqual(before);

    await split.click({ force: true });
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-layout",
      "split"
    );
    await expect(page.locator("#view-code")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  test("1000px 以上でだけ、情報・共有・コードに文字が添わる", async ({
    page,
  }) => {
    await openEditor(page);
    const texts = page.locator(".chrome .toolbar-btn-text");
    await page.setViewportSize({ width: 1120, height: 800 });
    await expect(texts).toHaveText(["情報", "共有", "コード"]);
    for (const text of await texts.all()) await expect(text).toBeVisible();
    // 名前は見えている語を含む (声で操作する人が見えている語で呼べる)。
    await expect(page.locator("#sketch-info-toggle")).toHaveAccessibleName(
      /情報/
    );
    await expect(page.locator("#share-toggle")).toHaveAccessibleName(/共有/);
    await expect(page.locator("#view-code")).toHaveAccessibleName(/コード/);

    await page.setViewportSize({ width: 999, height: 800 });
    for (const text of await texts.all()) await expect(text).toBeHidden();
  });
});
