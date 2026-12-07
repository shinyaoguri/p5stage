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

import { hasSketchCanvas } from "./helpers";

/** 種として置いてある作品 (e2e/seed.sql)。 */
const PUBLIC_ID = "E2EPublicSketch0";
const UNLISTED_ID = "E2EUnlistedSkt01";
const AUTHOR = "e2e-author";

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
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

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

  test("login が違えば正典 URL へ 302 する", async ({ page }) => {
    // 作者が GitHub で改名しても古いリンクが生きる形。Gist は同じ形の URL が
    // 改名で 404 になるので、その穴をこちらで塞いでいる (ADR 0011)。
    const response = await page.goto(`/@oldname/${PUBLIC_ID}`);

    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(`/@${AUTHOR}/${PUBLIC_ID}`);
  });

  test("恒久リンク /s/:id も正典 URL へ 302 する", async ({ page }) => {
    await page.goto(`/s/${PUBLIC_ID}`);

    expect(new URL(page.url()).pathname).toBe(`/@${AUTHOR}/${PUBLIC_ID}`);
  });

  test("正典 URL を canonical として申告する", async ({ page }) => {
    // /s/:id からも来られるので、検索エンジンには 1 つを正として伝える。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      new RegExp(`/@${AUTHOR}/${PUBLIC_ID}$`)
    );
  });

  test("公開作品はエッジに載せる", async ({ page }) => {
    const response = await page.request.get(`/@${AUTHOR}/${PUBLIC_ID}`);

    expect(response.headers()["cache-control"]).toContain("s-maxage");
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

function viewButton(page: Page, mode: "read" | "interact" | "split") {
  return page.locator(`#view-${mode}`);
}

test.describe("作品ページの表示モード (#321)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("既定は重ね・操作。コードは実行面に重なり、マウスはスケッチへ届く", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(viewButton(page, "interact")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // コードは実行面の箱の中にある。
    const stage = await page.locator("#stage").boundingBox();
    const code = await page
      .locator('.sketch-file[data-file="sketch.js"]')
      .boundingBox();
    if (stage === null || code === null)
      throw new Error("実行面かコードが描かれていません");
    expect(code.y).toBeGreaterThanOrEqual(stage.y);
    expect(code.y + code.height).toBeLessThanOrEqual(stage.y + stage.height);

    await expect(page.locator(".sketch-code")).toHaveCSS(
      "pointer-events",
      "none"
    );
    expect(await topAtStageCenter(page)).toBe("sketch");

    // 重ねている間も、タブは押せる。
    await page.locator('.sketch-tab[data-file="notes.txt"]').click();
    await expect(
      page.locator('.sketch-file[data-file="notes.txt"]')
    ).toBeVisible();
  });

  test("重ね・読む では、コードがホイールを受けて枠の中でスクロールする", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await makeCodeLong(page);
    const stage = await page.locator("#stage").boundingBox();
    if (stage === null) throw new Error("実行面が描かれていません");
    const center = {
      x: stage.x + stage.width / 2,
      y: stage.y + stage.height / 2,
    };

    // 重ね・操作の間は、ホイールはコードに届かない。
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, 400);
    // スクロールは非同期に進む。届いていれば動き出す間を置いてから見る。
    await page.waitForTimeout(500);
    expect(await codeScrollTop(page)).toBe(0);

    await viewButton(page, "read").click();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "read"
    );
    expect(await topAtStageCenter(page)).toBe("code");
    // 重ね・操作の間のホイールはスケッチの文書からページへ伝わることがある
    // (滑らかなスクロールが続く)。止まってから位置を測り直す。
    await expect
      .poll(async () => {
        const first = await page.evaluate(() => window.scrollY);
        await page.waitForTimeout(150);
        return first === (await page.evaluate(() => window.scrollY));
      })
      .toBe(true);
    const before = await page.locator("#stage").boundingBox();
    if (before === null) throw new Error("実行面が描かれていません");
    await page.mouse.move(
      before.x + before.width / 2,
      before.y + before.height / 2
    );
    await page.mouse.wheel(0, 400);
    await expect.poll(() => codeScrollTop(page)).toBeGreaterThan(0);
    // ページ自体はスクロールしない (コードの枠の中で受ける)。
    const after = await page.locator("#stage").boundingBox();
    expect(after?.y).toBe(before.y);
  });

  test("分ける: 広い画面ではコードが左・実行面が右に並び、関連作品は下に回る", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await viewButton(page, "split").click();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "split"
    );

    const stage = await page.locator("#stage").boundingBox();
    const code = await page.locator(".sketch-code").boundingBox();
    const main = await page.locator(".sketch-main").boundingBox();
    const aside = await page.locator(".sketch-related").boundingBox();
    if (stage === null || code === null || main === null || aside === null)
      throw new Error(
        "実行面・コード・本文・関連作品のどれかが描かれていません"
      );

    expect(code.x + code.width).toBeLessThanOrEqual(stage.x);
    // コード欄は実行面と同じ高さに収まる (長いコードでページが伸びない)。
    expect(Math.round(code.height)).toBe(Math.round(stage.height));
    expect(aside.y).toBeGreaterThanOrEqual(main.y + main.height);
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

  test("選んだモードは再読み込みしても残り、?view= はそれより優先する", async ({
    page,
  }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await viewButton(page, "read").click();

    await page.reload();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "read"
    );
    await expect(viewButton(page, "read")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // URL の指定は覚えた値より強い。切り替えると URL の値も変わる (そのまま共有できる)。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}?view=split`);
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "split"
    );
    await viewButton(page, "interact").click();
    await expect(page).toHaveURL(/[?&]view=interact\b/);

    // `?view=` が無い URL には足さない (正典の URL を汚さない)。
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);
    await viewButton(page, "split").click();
    expect(new URL(page.url()).search).toBe("");
  });
});

test.describe("作品ページの表示モード (JS 無し)", () => {
  test.use({ javaScriptEnabled: false });

  test("重ねたコードを読め、スクロールできる", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    const code = page.locator('.sketch-file[data-file="sketch.js"]');
    await expect(code).toContainText("E2E_SKETCH_MARKER");
    await expect(page.locator(".sketch-code")).toHaveCSS(
      "pointer-events",
      "auto"
    );
    await expect(code).toHaveCSS("opacity", "1");
  });
});

test.describe("作品ページの関連作品", () => {
  const shelf = (page: Page, kind: string) =>
    page.locator(`.related-shelf[data-related="${kind}"]`);

  test("この作品の派生が並び、限定公開の派生は出ない", async ({ page }) => {
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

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

    // 同じ作者の公開の種は作者の棚に出る。限定公開の派生はどの棚にも出ない。
    await expect(
      shelf(page, "owner").getByRole("link", { name: /E2E 公開スケッチ/ })
    ).toBeVisible();
    await expect(page.getByText("E2E 関連の限定派生")).toHaveCount(0);
  });

  test("広い画面では本文の右に並び、実行面は画面の高さに収まる", async ({
    page,
  }) => {
    // 横に広く縦に低い画面。幅いっぱいの 16:10 だと実行面の下端が画面の外に出る大きさで、
    // 高さの上限が効いていることを見られる (1440x900 では上限に届かず見分けられない)。
    await page.setViewportSize({ width: 1920, height: 700 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    const main = await page.locator(".sketch-main").boundingBox();
    const aside = await page.locator(".sketch-related").boundingBox();
    const stage = await page.locator("#stage").boundingBox();
    if (main === null || aside === null || stage === null)
      throw new Error("本文・関連作品・実行面のどれかが描かれていません");

    expect(aside.x).toBeGreaterThanOrEqual(main.x + main.width);
    expect(aside.y).toBeLessThan(main.y + main.height);
    expect(stage.y + stage.height).toBeLessThanOrEqual(700);
  });

  test("狭い画面では本文の下に回る", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${AUTHOR}/${PUBLIC_ID}`);

    const main = await page.locator(".sketch-main").boundingBox();
    const aside = await page.locator(".sketch-related").boundingBox();
    if (main === null || aside === null)
      throw new Error("本文か関連作品が描かれていません");

    expect(aside.y).toBeGreaterThanOrEqual(main.y + main.height);
  });
});
