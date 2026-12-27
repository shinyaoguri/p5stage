/** 帯の要素は画面内に収まり、押す先が重ならない。狭い幅でも 1 段 (ADR 0123)。 */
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
  openInspector,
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
          "a, button, input, h1, #viewer-login, .sketch-like, .sketch-broadcast, .sketch-unlisted"
        ),
      ].filter(
        (element) =>
          visible(element) &&
          element.closest("[popover], .menu-panel") === null &&
          element.parentElement?.closest("a, button") == null
      );
      // 左下へ下ろした札 (名前の入力欄・名札) は帯の段の外にあってよい。
      const inCard = (element: Element) =>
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
      parts.forEach((one, a) => {
        for (const other of parts.slice(a + 1)) {
          // 入れ子 (いいねの器と、JS が差し込むいいねのボタン) は重なりに数えない。
          if (one.contains(other) || other.contains(one)) continue;
          const first = one.getBoundingClientRect();
          const second = other.getBoundingClientRect();
          if (
            first.left < second.right - 0.5 &&
            second.left < first.right - 0.5 &&
            first.top < second.bottom - 0.5 &&
            second.top < first.bottom - 0.5
          ) {
            overlaps.push(`${name(one)} × ${name(other)}`);
          }
        }
      });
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

/** 各幅の帯に収まり、はみ出しも重なりも無いこと。幅ごとの共通の操作の位置を返す。 */
async function expectOneRow(
  page: Page,
  selector: string,
  state: string
): Promise<Map<number, BarLayout["common"]>> {
  const positions = new Map<number, BarLayout["common"]>();
  // 表示モードと共有は JS が組み立てる。揃ってから測る。
  if (selector === ".sketch-bar")
    await expect(page.locator(`${selector} #view-menu-toggle`)).toBeAttached();
  await expect(page.locator("#share-toggle")).toBeAttached();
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

test.describe("幅ごとに帯の内側に収まる (#714)", () => {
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
    await page.locator("#inspect-close").click();
    await expectOneRow(page, ".editor-bar", "パネルを閉じた・長い題");
    await page.locator("#inspect-open").click();

    await typeIntoEditor(page, "// 書き換え");
    await expect(page.locator("#save-state")).toHaveAttribute(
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

  test("共有・アカウントは両方の帯に残し、表示と情報はエディタではインスペクタに置く", async ({
    page,
  }) => {
    const id = await saveSketch(page, "E2E 両画面の帯");
    const editor = await expectOneRow(page, ".editor-bar", "エディタ");
    await waitForSeal(page, id);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    const sketch = await expectOneRow(page, ".sketch-bar", "作品ページ");
    for (const { width } of VIEWPORTS) {
      expect(Object.keys(editor.get(width) ?? {})).toEqual(["menu"]);
      expect(Object.keys(sketch.get(width) ?? {})).toEqual(
        COMMON.map(([key]) => key)
      );
    }
  });
});

test.describe("狭い幅の帯", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test("作品名はパネルを閉じている間だけ右端に出て、書いている間は薄くなる", async ({
    page,
  }) => {
    await openEditor(page);
    const title = page.locator("#project-details");
    // 開いている間は入力欄だけに見える。見出しは読み上げに残す。
    expect((await title.boundingBox())!.width).toBeLessThanOrEqual(1);
    await expect(title).toHaveRole("heading");
    await page.locator("#inspect-close").click();
    const box = (await title.boundingBox())!;
    expect(box.width).toBeGreaterThan(40);
    expect(box.x).toBeGreaterThan(100);
    await typeIntoEditor(page, "// coding");
    await expect(page.locator(".editor-bar .chrome")).toHaveCSS(
      "opacity",
      "0.19"
    );
    await expect(page.locator("#run")).toHaveClass(/is-stale/);
    await expect(page.locator("#run")).toHaveCSS("opacity", "1");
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

  test("表示をキーボードだけで変更し、インスペクタを閉じて戻れる", async ({
    page,
  }) => {
    await openEditor(page);
    await page.locator("#inspect-close").focus();
    await page.keyboard.press("Tab");
    await expect(page.locator("#inspect-tab-work")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#inspect-tab-view")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#view-overlay")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-layout", "split");
    await page.locator("#inspect-close").press("Enter");
    await expect(page.locator("#inspect-open")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#inspect-close")).toBeFocused();
    await expect(page.locator("#view-split")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });
});
test("表示のタブから、作品だけの表示と分割を切り替えられる", async ({
  page,
}) => {
  await openEditor(page);
  await openInspector(page, "view");
  await page.locator("#view-art").click();
  await page.locator("#view-split").click();
  await expect(page.locator("html")).toHaveAttribute("data-layout", "split");
});
