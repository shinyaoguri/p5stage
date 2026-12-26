/**
 * 作品ページ (Phase 2-4)。
 *
 * ここでしか確かめられないのは 3 つ。**閲覧にログインが要らないこと**、
 * **正典 URL に寄せる 302**、そして**閲覧者の画面でも別オリジンの iframe で
 * スケッチが動くこと** (要件 3.4 / 5.1)。
 *
 * 作品は playwright.config.ts が D1 と R2 に直に置いている。保存して作る道は
 * `flow.spec.ts` が踏むが (Phase 2-7)、限定公開・404・302 のような**多様な状態**を
 * 揃えるには種の方が安い。種の `revision_checked_at` は今なので再検証の間隔に入らず、
 * **このテストの間 Worker から GitHub へは出ていかない**。
 */

import { expect, type Page, test } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  hasSketchCanvas,
  login,
  openEditor,
  openInfoPanel,
  openSideDrawer,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";

/** 種として置いてある作品 (e2e/seed.sql)。 */
const PUBLIC_ID = "E2EPublicSketch0";
const UNLISTED_ID = "E2EUnlistedSkt01";
const AUTHOR = "e2e-author";
/** 同じ作者の別の作品 (`seed.sql`)。 */
const OTHER_ID = "E2EAssetSketch01";
/** コードの出し入れを覚えていた頃のキー (ADR 1181 で使わなくした)。 */
const OLD_VIEW_MODE_KEY = "p5stage:sketch-view-mode";

/** 形は正しいが存在しない ID。 */
const ABSENT_ID = "AAAAAAAAAAAAAAAA";

test.describe("作品ページ", () => {
  test("未ログインで開けて、メタ情報とコードが出る", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    await expect(page.locator("h1")).toHaveText("E2E 公開スケッチ");
    await expect(page.locator(".sketch-author")).toContainText(AUTHOR);
    // コードは SSR が出しているので、JS を待たずに読める。
    await expect(
      page.locator('.sketch-file[data-file="sketch.js"]')
    ).toContainText("E2E_SKETCH_MARKER");
  });

  test("閲覧者の画面でも別オリジンの iframe でスケッチが動く", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    // ランナーは別オリジン (要件 5.1)。中身は srcdoc のスケッチ文書に入る。
    await expect(page.locator("#stage iframe.preview-frame")).toBeAttached();
    await expect
      .poll(() => hasSketchCanvas(page), { timeout: 15_000 })
      .toBe(true);
  });

  test("最初は sketch.js が開いていて、タブで他のファイルへ移れる", async ({
    page,
  }) => {
    // 既定の「作品」はコードを出さない。コードを重ねる形で開く (#466)。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=overlay`);

    await expect(
      page.locator('.sketch-file[data-file="sketch.js"]')
    ).toBeVisible();
    await expect(
      page.locator('.sketch-file[data-file="notes.txt"]')
    ).toBeHidden();

    await page.locator('.sketch-tab[data-file="notes.txt"]').click();

    await expect(
      page.locator('.sketch-file[data-file="notes.txt"]')
    ).toBeVisible();
    await expect(
      page.locator('.sketch-file[data-file="sketch.js"]')
    ).toBeHidden();
  });

  test("login が違えば正規 URL へ 302 する", async ({ page }) => {
    // 作者が GitHub で改名しても古いリンクが生きる形。Gist は同じ形の URL が
    // 改名で 404 になるので、その穴をこちらで塞いでいる (ADR 0011)。
    const response = await page.goto(`/@oldname/${PUBLIC_ID}`);

    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(`/@${AUTHOR}/${PUBLIC_ID}`);
  });

  test("恒久リンク /s/:id も正規 URL へ 302 する", async ({ page }) => {
    await page.goto(`/s/${PUBLIC_ID}`);

    expect(new URL(page.url()).pathname).toBe(`/@${AUTHOR}/${PUBLIC_ID}`);
  });

  test("正規 URL を canonical として申告する", async ({ page }) => {
    // /s/:id からも来られるので、検索エンジンには 1 つを正として伝える。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      new RegExp(`/@${AUTHOR}/${PUBLIC_ID}$`)
    );
  });

  test("公開作品の HTML でデータのキャッシュ期限を延ばさない", async ({
    page,
  }) => {
    const response = await page.request.get(`/@${AUTHOR}/${PUBLIC_ID}`);

    expect(response.headers()["cache-control"]).toBe(
      "public, max-age=0, must-revalidate"
    );
  });

  test("限定公開は共有キャッシュに載せず、検索エンジンにも載せない", async ({
    page,
  }) => {
    // 「URL を知る人だけ」という約束は、共有キャッシュや検索結果に出た時点で崩れる。
    const response = await page.goto(`/@${AUTHOR}/${UNLISTED_ID}`);

    expect(response?.headers()["cache-control"]).toContain("no-store");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
  });

  test("限定公開には private ではない旨の注意書きを出す", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${UNLISTED_ID}`);

    await expect(page.locator(".sketch-warning")).toContainText(
      "URL を知っている人は誰でも"
    );
  });

  test("存在しない作品は 404 (他人のものでも同じ応答)", async ({ page }) => {
    const response = await page.request.get(`/@${AUTHOR}/${ABSENT_ID}`);

    expect(response.status()).toBe(404);
  });

  test("形の違う ID は 404 (D1 まで持って行かない)", async ({ page }) => {
    for (const id of ["short", "x".repeat(64)]) {
      const response = await page.request.get(
        `/@${AUTHOR}/${encodeURIComponent(id)}`
      );
      expect(response.status()).toBe(404);
    }
  });

  test("恒久リンクも存在しなければ 404", async ({ page }) => {
    const response = await page.request.get(`/s/${ABSENT_ID}`, {
      maxRedirects: 0,
    });

    expect(response.status()).toBe(404);
  });
});

/**
 * 関連作品 (UI 刷新 U-5)。種は e2e/seed.sql の `E2EKin…` (別の作者 `e2e-kin`)。
 *
 * どの棚も公開作品だけを出すこと・同じ作品を 2 つの棚に出さないことの細部は
 * 単体テスト (`related-sketches.test.ts`) が固定する。ここで見るのは、作品ページに
 * 3 つの棚が描かれ、限定公開が混ざらないことと、幅に応じた配置。
 */
/** 実行面の中央に何があるか (重ねたコードが素通しなら実行 iframe)。 */
async function topAtStageCenter(page: Page): Promise<string> {
  return page.evaluate(() => {
    const stage = document.querySelector("#stage");
    if (stage === null) return "none";
    const box = stage.getBoundingClientRect();
    const top = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2
    );
    if (top === null) return "none";
    if (top.matches("iframe.preview-frame")) return "sketch";
    if (top.closest(".sketch-code") !== null) return "code";
    return top.tagName.toLowerCase();
  });
}

/** 今開いているファイルを、枠より長くなるまで伸ばす (スクロールを確かめるため)。 */
async function makeCodeLong(page: Page): Promise<void> {
  await page.evaluate(() => {
    const block = document.querySelector<HTMLElement>(
      '.sketch-file[data-file="sketch.js"]'
    );
    if (block === null) throw new Error("sketch.js が描かれていません");
    block.textContent += Array.from(
      { length: 200 },
      (_, i) => `// e2e-line ${i}`
    ).join("\n");
  });
}

async function codeScrollTop(page: Page): Promise<number> {
  return page
    .locator('.sketch-file[data-file="sketch.js"]')
    .evaluate((block) => block.scrollTop);
}

/** 表示モードの 2 つのボタン (ADR 0099 決定 4)。エディタと同じ id。 */
function viewButton(page: Page, button: "code" | "split") {
  return page.locator(`#view-${button}`);
}

test.describe("作品ページの表示モード (#321 → #466)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("既定は作品だけ。作品は帯の下から画面いっぱいに描かれ、マウスはスケッチへ届く", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    // 「コード」は押されておらず、「分ける」はコードを出すまで押せない (隠さずに置く —
    // ADR 0110 決定 5)。
    await expect(viewButton(page, "code")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(viewButton(page, "split")).toHaveAttribute(
      "aria-disabled",
      "true"
    );

    // 帯のすぐ下から、画面の右端と下端まで (#466)。
    const bar = await page.locator(".sketch-bar").boundingBox();
    const stage = await page.locator("#stage").boundingBox();
    if (bar === null || stage === null)
      throw new Error("帯か実行面が描かれていません");
    expect(Math.round(stage.y)).toBe(Math.round(bar.y + bar.height));
    expect(stage.x).toBe(0);
    expect(Math.round(stage.width)).toBe(1280);
    expect(Math.round(stage.y + stage.height)).toBe(800);

    // コードは出ない (中身は DOM にあり、重ねる・分けると出る)。
    await expect(page.locator(".sketch-code")).toBeHidden();
    await expect(
      page.locator('.sketch-file[data-file="sketch.js"]')
    ).toContainText("E2E_SKETCH_MARKER");
    expect(await topAtStageCenter(page)).toBe("sketch");
  });

  test("重ねると、コードが影付きの文字で作品に重なり、ホイールを受けて枠の中でスクロールする", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await makeCodeLong(page);

    await viewButton(page, "code").click();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "overlay"
    );
    expect(await topAtStageCenter(page)).toBe("code");

    // コードは実行面の箱の中にあり、地も枠も敷かず文字の影で読ませる (ADR 0076)。
    const stage = await page.locator("#stage").boundingBox();
    const code = page.locator('.sketch-file[data-file="sketch.js"]');
    const box = await code.boundingBox();
    if (stage === null || box === null)
      throw new Error("実行面かコードが描かれていません");
    expect(box.y).toBeGreaterThanOrEqual(stage.y);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height);
    await expect(code).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(code).not.toHaveCSS("text-shadow", "none");
    // 明のときだけ影の手前に 1px の縁が入る。暗は色の無い影で見え方を変えない (#598)。
    await expect(code).not.toHaveCSS("text-shadow", /0px 0px 1px/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(code).toHaveCSS(
      "text-shadow",
      /^rgb\(246, 246, 241\) 0px 0px 1px, (rgb\(246, 246, 241\) 0px 0px 1px, ){2}rgb\(246, 246, 241\) 0px 0px 3px/
    );
    await page.emulateMedia({ colorScheme: "dark" });

    await page.mouse.move(
      stage.x + stage.width / 2,
      stage.y + stage.height / 2
    );
    await page.mouse.wheel(0, 400);
    await expect.poll(() => codeScrollTop(page)).toBeGreaterThan(0);
    // ページ自体は動かない (全面表示で、コードの枠の中で受ける)。
    const after = await page.locator("#stage").boundingBox();
    expect(after?.y).toBe(stage.y);

    // タブで他のファイルへ移れる。
    await page.locator('.sketch-tab[data-file="notes.txt"]').click();
    await expect(
      page.locator('.sketch-file[data-file="notes.txt"]')
    ).toBeVisible();
  });

  test("分ける: 広い画面ではコードが左・実行面が右に並び、どちらも帯の下の高さいっぱい", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await viewButton(page, "code").click();
    await viewButton(page, "split").click();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "split"
    );

    const stage = await page.locator("#stage").boundingBox();
    const code = await page.locator(".sketch-code").boundingBox();
    if (stage === null || code === null)
      throw new Error("実行面かコードが描かれていません");

    expect(code.x + code.width).toBeLessThanOrEqual(stage.x);
    // コード欄は実行面と同じ高さに収まる (長いコードでページが伸びない)。
    expect(Math.round(code.height)).toBe(Math.round(stage.height));
    expect(Math.round(stage.y + stage.height)).toBe(800);
    expect(await topAtStageCenter(page)).toBe("sketch");
  });

  test("分ける: 狭い画面では実行面の下にコードを積む", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=split`);

    const stage = await page.locator("#stage").boundingBox();
    const code = await page.locator(".sketch-code").boundingBox();
    if (stage === null || code === null)
      throw new Error("実行面かコードが描かれていません");
    expect(code.y).toBeGreaterThanOrEqual(stage.y + stage.height);
  });

  test("コードを出したまま読み込み直しても別の作品へ移っても、作品だけで始まる (並べ方は覚える)", async ({
    page,
  }) => {
    const view = page.locator(".sketch-page");
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await viewButton(page, "code").click();
    await viewButton(page, "split").click();
    await expect(view).toHaveAttribute("data-view", "split");

    // 同じ作品の再読み込み・再訪、別の作品。どれも前の出し入れを引き継がない。
    for (const open of [
      () => page.reload(),
      () => page.goto(`/@${AUTHOR}/${OTHER_ID}`),
      () => page.goto(`/@${AUTHOR}/${PUBLIC_ID}`),
    ]) {
      await open();
      await expect(view).toHaveAttribute("data-view", "work");
      await expect(viewButton(page, "code")).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      await expect(page.locator(".sketch-code")).toBeHidden();

      // 出すと、覚えた並べ方 (分ける) で出る。出したまま次へ移る。
      await viewButton(page, "code").click();
      await expect(view).toHaveAttribute("data-view", "split");
    }
    // `?view=` が無い URL には足さない (正規 URL を汚さない)。
    expect(new URL(page.url()).search).toBe("");
  });

  test("前の版が覚えた「コードを出す」が端末に残っていても、一瞬も出さずに消す", async ({
    page,
  }) => {
    await page.addInitScript((key) => {
      localStorage.setItem(key, "split");
      // 描き始めから、見え方の値の移り変わりをすべて残す。
      const seen: (string | null)[] = [];
      Object.assign(window, { __views: seen });
      new MutationObserver((records) => {
        for (const { target } of records) {
          if (target instanceof Element && target.matches(".sketch-page")) {
            seen.push(target.getAttribute("data-view"));
          }
        }
      }).observe(document, {
        attributes: true,
        attributeFilter: ["data-view"],
        subtree: true,
      });
    }, OLD_VIEW_MODE_KEY);
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(viewButton(page, "code")).toBeVisible();
    await expect
      .poll(() => hasSketchCanvas(page), { timeout: 15_000 })
      .toBe(true);

    await expect(page.locator(".sketch-code")).toBeHidden();
    const seen = await page.evaluate(
      () => (window as unknown as { __views: (string | null)[] }).__views
    );
    expect(seen).toEqual(["work"]);
    expect(
      await page.evaluate((key) => localStorage.getItem(key), OLD_VIEW_MODE_KEY)
    ).toBeNull();
  });

  test("?view= の指定は既定より優先し、切り替えると URL の値も変わる", async ({
    page,
  }) => {
    const view = page.locator(".sketch-page");
    // 前の呼び名 (重ね・読む / 重ね・操作) のリンクも開ける。
    for (const [value, mode] of [
      ["work", "work"],
      ["overlay", "overlay"],
      ["split", "split"],
      ["read", "overlay"],
      ["interact", "work"],
    ] as const) {
      await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=${value}`);
      await expect(view, `?view=${value}`).toHaveAttribute("data-view", mode);
    }

    // 切り替えた形のまま共有でき、読み込み直しても保たれる。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=split`);
    await expect(view).toHaveAttribute("data-view", "split");
    await viewButton(page, "code").click();
    await expect(page).toHaveURL(/[?&]view=work\b/);
    await viewButton(page, "code").click();
    await expect(page).toHaveURL(/[?&]view=split\b/);
    await page.reload();
    await expect(view).toHaveAttribute("data-view", "split");

    // 指定付きで見た後も、指定の無い URL は作品だけで始まる。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(view).toHaveAttribute("data-view", "work");
  });

  test("正しくない ?view= は指定なしと同じで、作品だけで始まり URL も書き換えない", async ({
    page,
  }) => {
    const view = page.locator(".sketch-page");
    for (const value of ["stacked", "SPLIT", ""]) {
      await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=${value}`);
      await expect(view, `?view=${value}`).toHaveAttribute("data-view", "work");
      await viewButton(page, "code").click();
      await expect(view).toHaveAttribute("data-view", "overlay");
      expect(new URL(page.url()).search).toBe(`?view=${value}`);
    }
  });

  test("コードを隠して出し直すと前の並べ方に戻る。キーはエディタと同じ", async ({
    page,
  }) => {
    const view = page.locator(".sketch-page");
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=split`);
    await expect(viewButton(page, "split")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // ⌘/Ctrl + \ で隠す → 出すと分けた並べ方に戻る。
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(view).toHaveAttribute("data-view", "work");
    await expect(viewButton(page, "split")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(view).toHaveAttribute("data-view", "split");

    // ⌘/Ctrl + Shift + \ で並べ方だけ変わる。隠していれば出して分ける。
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(view).toHaveAttribute("data-view", "overlay");
    await viewButton(page, "code").click();
    await expect(view).toHaveAttribute("data-view", "work");
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(view).toHaveAttribute("data-view", "split");

    // 隠したまま読み込み直しても、出せば覚えた並べ方 (分ける) に戻る。
    await viewButton(page, "code").click();
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(view).toHaveAttribute("data-view", "work");
    await viewButton(page, "code").click();
    await expect(view).toHaveAttribute("data-view", "split");
  });
});

test.describe("作品ページ (JS 無し)", () => {
  test.use({ javaScriptEnabled: false });

  test("題・作者・コードを読め、「情報」と履歴・関連作品も開く", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    await expect(page.locator(".sketch-bar h1")).toHaveText("E2E 公開スケッチ");
    await expect(page.locator(".sketch-bar .sketch-author")).toBeVisible();

    // スケッチは動かないので、コードを重ねる形で読ませる。
    const code = page.locator('.sketch-file[data-file="sketch.js"]');
    await expect(code).toBeVisible();
    await expect(code).toContainText("E2E_SKETCH_MARKER");

    // 「情報」もドロワーもネイティブの popover なので、JS が無くても開く。
    await page.locator("#sketch-info-toggle").click();
    const panel = page.locator("#sketch-info");
    await expect(panel).toBeVisible();
    await expect(page.locator(".sketch-description")).toBeVisible();
    await page.locator("#sketch-related-open").click();
    await expect(page.locator("#sketch-related")).toBeVisible();
    // 下のパネルは隠れ、ドロワーに重ならない。
    await expect(panel).toBeHidden();
  });
});

test.describe("作品ページの帯と「情報」 (#466 / #712)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("帯の左に題・作者・いいね、右に情報・共有・表示モード・全画面・右端のメニューが並ぶ", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    const bar = page.locator(".sketch-bar");

    // 高さはサイトのヘッダー・エディタの帯と同じ 2.75rem (下線込み)。
    const box = await bar.boundingBox();
    expect(box?.height).toBe(44);

    await expect(
      bar.getByRole("link", { name: "p5stage (トップへ)" })
    ).toHaveAttribute("href", "/");
    await expect(bar.locator("h1")).toHaveText("E2E 公開スケッチ");
    await expect(bar.locator(".sketch-author")).toHaveAttribute(
      "href",
      `/@${AUTHOR}`
    );
    await expect(bar.locator("#sketch-like")).toContainText("いいね");
    await expect(bar.locator("#sketch-view-mode")).toBeVisible();
    // 情報はアイコンで、広い幅 (1000px 以上) でだけ「情報」の文字を添える (ADR 0110 決定 5)。
    const info = bar.getByRole("button", { name: "作品情報" });
    await expect(info).toBeVisible();
    await expect(info.locator(".toolbar-btn-text")).toHaveText("情報");
    await expect(info.locator(".toolbar-btn-text")).toBeVisible();
    // アカウントと「その他」は右端の 1 つのメニュー (ADR 0099 決定 5)。
    await expect(
      bar.locator(".account-panel[data-ready='true']")
    ).toBeAttached();
    await expect(bar.locator("#account-menu-toggle")).toBeVisible();
    await expect(bar.getByRole("button", { name: /その他/ })).toHaveCount(0);
    // 公開作品に限定公開の札は出ない (器は JS が出し入れするので置いてある — #711)。
    await expect(bar.locator(".sketch-unlisted")).toBeHidden();

    // サイトのヘッダー・フッターは出さない (全面表示)。
    await expect(page.locator("header.site-header")).toHaveCount(0);
    await expect(page.locator("footer.site-footer")).toHaveCount(0);
  });

  test("全画面のボタンは「この画面に映す」と名乗り、入っている間は出るアイコンだけにする", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    const button = page.locator(".sketch-bar #fullscreen");
    const text = button.locator(".toolbar-btn-text");
    await expect(button).toHaveAccessibleName("この画面に映す (全画面表示)");
    await expect(text).toHaveText("この画面に映す");
    await expect(text).toBeVisible();

    await button.click();
    await expect(button).toHaveAttribute("data-fullscreen", "true");
    await expect(button).toHaveAccessibleName("全画面表示を終わる");
    await expect(text).toHaveCount(0);

    await button.click();
    await expect(button).toHaveAttribute("data-fullscreen", "false");
    await expect(text).toHaveText("この画面に映す");
  });

  test("狭い幅では「表示」のメニューに「この画面に映す」が並ぶ", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator(".sketch-bar #fullscreen")).toBeHidden();
    await page.locator("#view-menu-toggle").click();
    await expect(page.locator("#view-menu-fullscreen")).toHaveText(
      "この画面に映す"
    );
  });

  test("「情報」はボタンの下に小さく開き、Esc・外側のクリックで閉じる", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    const toggle = page.locator("#sketch-info-toggle");
    const panel = await openInfoPanel(page);

    // 帯のすぐ下に、右端をボタンにそろえて開く。
    const button = await toggle.boundingBox();
    const box = await panel.boundingBox();
    if (button === null || box === null) throw new Error("描かれていません");
    expect(
      Math.abs(box.x + box.width - (button.x + button.width))
    ).toBeLessThan(1);
    expect(box.y).toBeGreaterThanOrEqual(44);
    expect(box.y).toBeLessThan(56);

    await expect(panel.locator(".sketch-description")).toHaveText(
      "E2E のための作品です。"
    );
    await expect(panel.locator(".sketch-tags a").first()).toBeVisible();
    await expect(panel.locator("#sketch-license")).toBeVisible();
    // 行の並びと表記は、エディタと同じ定義 (lib/sketches/sketch-about.ts) から引く (ADR 0083)。
    // 派生の作品なら最後に派生元が続くので、頭の 3 行を見る。作者と更新は題の下の 1 行 (#549)。
    expect(
      (await panel.locator(".sketch-facts dt").allTextContents()).slice(0, 3)
    ).toEqual(["公開範囲", "ライセンス", "AI の関与"]);
    await expect(panel.locator(".sketch-byline a")).toHaveAttribute(
      "href",
      /^\/@/
    );
    await expect(
      panel.locator(".sketch-byline .sketch-updated time")
    ).toBeVisible();
    await expect(panel.locator('[data-fact="visibility"]')).toHaveText("公開");
    // 作者にだけ見えるもの (閲覧数・Gist・編集・削除) と通報は、ログインしていなければ出ない。
    for (const selector of [
      ".sketch-own",
      "#sketch-gist",
      "#sketch-info-edit",
      "#sketch-danger",
      "#sketch-report",
    ]) {
      await expect(panel.locator(selector), selector).toBeHidden();
    }

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();

    await openInfoPanel(page);
    await page.locator(".sketch-bar h1").click();
    await expect(panel).toBeHidden();
  });

  test("「情報」から履歴・関連作品のドロワーを開くとパネルは閉じ、閉じたらボタンへ戻る", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    for (const kind of ["history", "related"] as const) {
      const drawer = await openSideDrawer(page, kind);
      // 右端に、画面の高さいっぱいで。
      await expect
        .poll(async () => {
          const box = await drawer.boundingBox();
          return box === null ? null : Math.round(box.x + box.width);
        })
        .toBe(1280);
      await drawer.getByRole("button", { name: "閉じる" }).click();
      await expect(drawer).toBeHidden();
      await expect(page.locator("#sketch-info")).toBeHidden();
      await expect(page.locator("#sketch-info-toggle")).toBeFocused();
    }
  });

  test("#history・#related で来ると該当のドロワーが開き、無ければ「情報」が開く", async ({
    page,
  }) => {
    // エディタの「履歴」「関連作品」が開く URL (`/s/<id>` からの転送をまたぐ)。
    await page.goto(`/s/${PUBLIC_ID}#history`);
    await expect(page.locator("#sketch-history")).toBeVisible();
    // 読み直しても開かないよう、`#` は外れる。
    expect(new URL(page.url()).hash).toBe("");

    await page.goto(`/s/${PUBLIC_ID}#related`);
    await expect(page.locator("#sketch-related")).toBeVisible();
    await expect(page.locator("#sketch-history")).toBeHidden();

    // 種の凍結した作品は中身のコピーが無く、履歴も無い。
    await page.goto("/s/E2EFrozenSketch0#history");
    await expect(page.locator("#sketch-info")).toBeVisible();
  });

  test("説明が長く画面が低くても、操作はスクロールせずに届く", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
      await page.locator(".sketch-description").evaluate((element) => {
        element.textContent = "長い説明。".repeat(200);
      });
      const panel = await openInfoPanel(page);
      const box = await panel.boundingBox();
      if (box === null) throw new Error("描かれていません");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await expect(page.locator("#sketch-related-open")).toBeInViewport({
        ratio: 1,
      });
      expect(
        await panel.evaluate((e) => e.scrollHeight - e.clientHeight)
      ).toBeLessThanOrEqual(0);
    }
  });

  test("限定公開は帯の題の横の札で示し、説明の 1 行は「情報」にある", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${UNLISTED_ID}`);
    await expect(page.locator(".sketch-bar .sketch-unlisted")).toHaveText(
      "限定公開"
    );
    const panel = await openInfoPanel(page);
    await expect(panel.locator(".sketch-warning")).toContainText(
      "URL を知っている人は誰でも"
    );
  });

  test("過去の版は作品の左上の札で示し、「最新へ」で戻れる", async ({
    page,
  }) => {
    await page.goto(
      `/@${AUTHOR}/${PUBLIC_ID}?rev=e2e0000000000000000000000000000000000000`
    );
    const card = page.locator("#sketch-past");
    await expect(card).toBeVisible();
    await expect(card).toContainText("過去の版を見ています");

    const stage = await page.locator("#stage").boundingBox();
    const box = await card.boundingBox();
    if (stage === null || box === null)
      throw new Error("実行面か札が描かれていません");
    // 作品の左上に重ねる (実行面から離れた所に出さない)。
    expect(box.x).toBeLessThan(stage.x + 16);
    expect(box.y).toBeLessThan(stage.y + 16);
    expect(box.y).toBeGreaterThanOrEqual(stage.y);

    await expect(card.getByRole("link", { name: "最新へ" })).toHaveAttribute(
      "href",
      `/@${AUTHOR}/${PUBLIC_ID}`
    );
  });

  test("凍結した作品は作品の左上の札で示す", async ({ page }) => {
    await page.goto(`/s/E2EFrozenSketch0`);
    const card = page.locator(".sketch-frozen");
    await expect(card).toBeVisible();
    await expect(card).toContainText("GitHub 上で削除されました");
    // 帯のすぐ下、左端 (種の凍結した作品は中身のコピーを持たず、実行面は無い)。
    const bar = await page.locator(".sketch-bar").boundingBox();
    const box = await card.boundingBox();
    if (bar === null || box === null)
      throw new Error("帯か札が描かれていません");
    expect(box.x).toBeLessThan(16);
    expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(box.y).toBeLessThan(bar.y + bar.height + 16);
  });

  test("狭い画面でも帯は 1 段で横にはみ出さず、題は作品の左下の札に下りる", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    const bar = page.locator(".sketch-bar");
    const box = await bar.boundingBox();
    expect(box?.height).toBe(44);
    // どの要素も画面の右端からはみ出さない。
    const overflow = await bar.evaluate((element) =>
      [...element.querySelectorAll<HTMLElement>("*")]
        .filter((child) => child.getClientRects().length > 0)
        .some((child) => child.getBoundingClientRect().right > 360 + 0.5)
    );
    expect(overflow).toBe(false);
    // 操作は 1 段目、題は作品の左下 (ADR 0110 決定 5)。
    const more = await page.locator("#account-menu-toggle").boundingBox();
    const title = await bar.locator("h1").boundingBox();
    if (more === null || title === null)
      throw new Error("帯が描かれていません");
    expect(more.y + more.height).toBeLessThanOrEqual(44);
    expect(title.y).toBeGreaterThan(800 / 2);
  });
});

/**
 * 関連作品 (UI 刷新 U-5 → 「情報」から開くドロワー — #712)。種は e2e/seed.sql の `E2EKin…`
 * (別の作者 `e2e-kin`)。
 *
 * どの棚も公開作品だけを出すこと・同じ作品を 2 つの棚に出さないことの細部は
 * 単体テスト (`related-sketches.test.ts`) が固定する。ここで見るのは、ドロワーに
 * 3 つの棚が描かれ、限定公開が混ざらないこと。
 */
test.describe("作品ページの関連作品", () => {
  const shelf = (page: Page, kind: string) =>
    page.locator(`.related-shelf[data-related="${kind}"]`);

  test("この作品の派生が並び、限定公開の派生は出ない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await openSideDrawer(page, "related");

    const derivatives = shelf(page, "derivatives");
    await expect(derivatives.locator(".related-shelf-heading")).toHaveText(
      "この作品の派生"
    );
    await expect(
      derivatives.getByRole("link", { name: /E2E 関連の派生/ })
    ).toHaveAttribute("href", "/@e2e-kin/E2EKinDerived001");
    await expect(page.getByText("E2E 関連の限定派生")).toHaveCount(0);
  });

  test("同じ作者の他の作品が並び、自分と限定公開は出ない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await openSideDrawer(page, "related");

    const owner = shelf(page, "owner");
    await expect(owner.locator(".related-shelf-heading")).toHaveText(
      `${AUTHOR} の他の作品`
    );
    await expect(
      owner.getByRole("link", { name: /E2E アセットスケッチ/ })
    ).toBeVisible();
    await expect(
      owner.getByRole("link", { name: /E2E 公開スケッチ/ })
    ).toHaveCount(0);
    await expect(page.getByText("E2E 限定公開スケッチ")).toHaveCount(0);
  });

  test("タグが同じ、他の作者の作品が並ぶ (派生は派生の棚にだけ出る)", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await openSideDrawer(page, "related");

    const tag = shelf(page, "tag");
    await expect(
      tag.getByRole("link", { name: /E2E 関連の同じタグ/ })
    ).toBeVisible();
    await expect(tag.getByRole("link", { name: /E2E 関連の派生/ })).toHaveCount(
      0
    );
  });

  test("限定公開の作品のページでも、並ぶのは公開作品だけ", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${UNLISTED_ID}`);
    await openSideDrawer(page, "related");

    // 同じ作者の公開の種は作者の棚に出る。限定公開の派生はどの棚にも出ない。
    await expect(
      shelf(page, "owner").getByRole("link", { name: /E2E 公開スケッチ/ })
    ).toBeVisible();
    await expect(page.getByText("E2E 関連の限定派生")).toHaveCount(0);
  });
});

/**
 * 狭い画面の帯の 2 段目 (題・作者・いいね・操作 — #670)。作者本人には「エディタで開く」と
 * 「派生させる」の 2 つが並ぶ。題の欄は縮む側 (`min-width: 0`) で、ほかが縮まないので、
 * スマホの幅では題が幅 0 になり、最後の操作が画面の外へ押し出されていた。
 */
test.describe("狭い画面の帯と名札 (#670 → ADR 0110 決定 5)", () => {
  const WIDTHS = [320, 375, 390] as const;
  /** 題を見分けられる幅 (px)。題の字 (0.875rem) でおよそ 4 文字。 */
  const READABLE_TITLE = 60;

  /** 帯と左下の名札の部品の箱と、操作の中心を押した先。 */
  async function measureWork(page: Page, actions: readonly string[]) {
    return page.evaluate((ids) => {
      const bar = document.querySelector(".sketch-bar");
      const title = document.querySelector(".sketch-title");
      if (bar === null || title === null) throw new Error("帯がありません");
      const parts = [...bar.querySelectorAll("*")].filter(
        (element) =>
          element.getClientRects().length > 0 &&
          element.closest("[popover], .menu-panel") === null
      );
      const hits = ids.map((id) => {
        const element = document.getElementById(id);
        if (element === null) return { id, hit: false };
        const rect = element.getBoundingClientRect();
        const found = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return { id, hit: found?.closest(`#${id}`) !== null };
      });
      return {
        titleWidth: title.getBoundingClientRect().width,
        titleFull: title.scrollWidth,
        left: Math.min(...parts.map((p) => p.getBoundingClientRect().left)),
        right: Math.max(...parts.map((p) => p.getBoundingClientRect().right)),
        viewport: window.innerWidth,
        hits,
      };
    }, actions);
  }

  async function expectFits(page: Page, actions: readonly string[]) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      const work = await measureWork(page, actions);
      // 題を見分けられる (短い題なら全体が出る)。
      expect(
        work.titleWidth,
        `${width}px の題の幅 (全体 ${work.titleFull}px)`
      ).toBeGreaterThanOrEqual(Math.min(work.titleFull, READABLE_TITLE));
      // どの部品も画面の内側にある。
      expect(work.left, `${width}px の左端`).toBeGreaterThanOrEqual(0);
      expect(work.right, `${width}px の右端`).toBeLessThanOrEqual(
        work.viewport + 0.5
      );
      // 見えている操作の中心を押すと、その操作になる。
      expect(work.hits, `${width}px の操作`).toEqual(
        actions.map((id) => ({ id, hit: true }))
      );
    }
  }

  test("作者本人: 題が読め、エディタで開くに届く", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, "水面のドローイング", "public");

    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await expectFits(page, ["sketch-edit-link"]);
    // 詰めた「編集」は見た目だけ。名前は元の文言のまま。
    await expect(page.locator("#sketch-edit-link")).toHaveAccessibleName(
      "エディタで開く"
    );
    await expect(page.locator("#sketch-edit-link")).toHaveText(/編集/);
  });

  test("他人の作品: 題が読め、いいねと派生させるに届く", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator("#sketch-fork-button")).toBeVisible();
    await expect(page.locator("#sketch-like-button")).toBeVisible();
    await expectFits(page, ["sketch-like-button", "sketch-fork-button"]);
    // 「いいね」の語は読み上げ用に残る。
    await expect(page.locator("#sketch-like-button")).toHaveAccessibleName(
      /いいね/
    );
  });

  test("ログインしていない: 題が読め、はみ出さない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();
    await expectFits(page, []);
  });

  test("PC の幅では題と操作が 1 段に全部出る", async ({ page }) => {
    await openEditor(page);
    await login(page);
    // 画面の大きさは開く前に決める (開いた後に変えると、組み直しの途中を測りうる)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator("#sketch-fork-button")).toBeVisible();
    // いいねは派生とは別に状態を引いてから、件数の表示をボタンに差し替える (like-button.ts)。
    // 派生が出た時点ではまだ件数のままのことがあるので、ボタンになるまで待つ (#784)。
    await expect(page.locator("#sketch-like-button")).toBeVisible();
    const work = await measureWork(page, [
      "sketch-like-button",
      "sketch-fork-button",
    ]);
    // 省略されていない (scrollWidth は整数に丸まるので切り上げて比べる)。
    expect(Math.ceil(work.titleWidth)).toBeGreaterThanOrEqual(work.titleFull);
    expect(work.hits.every((entry) => entry.hit)).toBe(true);
  });
});
