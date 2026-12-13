/**
 * 生きている作品の、古い版のサムネイルの回収 (#189 / ADR 0036)。
 *
 * 回収は Cron からしか走らず、材料は D1 (今の 1 枚) と R2 (上がっている画像と、その時刻) の
 * 両方にある。単体テストは「どれを消すか」の判断までしか見られないので、**保存の経路で
 * 実際に上がったサムネイルが、消えてよいものだけ消える**ことはここでしか確かめられない。
 *
 * 消えたことは**サムネイルの配信** (`/t/`) で見る。配信は D1 を引かず R2 にあるものを
 * 配るだけなので、R2 から消えたかどうかが外から読める。ブラウザのキャッシュを通さないよう、`page.request` で引く。
 *
 * 「置き換わった直後は消えない」は確かめない。ほかの回収のテストが並行して
 * `/__scheduled` を叩き、撮影が作品ページに出るまでの待ちも秒単位で揺れるので、
 * 約 7 秒の猶予の内側を外から狙えない。境界は単体テスト (`thumbnail-gc.test.ts`) が見る。
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  openEditor,
  runButton,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/**
 * 猶予が過ぎるまでの待ち (ミリ秒)。
 *
 * playwright.config.ts の `THUMBNAIL_GC_GRACE_HOURS` (約 7 秒) より確実に長く取る。
 */
const GRACE_WAIT_MS = 9_000;

/** 撮影 → 送信 → D1 → 作品ページ、が揃うまでの待ちの上限 (`thumbnail.spec.ts` と同じ)。 */
const PAGE_WAIT_MS = 30_000;

/**
 * 回収が回ってくるまでの待ちの上限。
 *
 * 1 回の起動で見る作品は、置き換えの印が猶予を過ぎたものを古い順に 500 件まで
 * (`SKETCH_LIMIT` — ADR 0134) で、続きは次の起動が処理する。ローカルの D1 は実行を
 * またいで作品が溜まり、ほかのテストの作品も同じ猶予で並ぶので、何回か要ることがある。
 */
const SWEEP_WAIT_MS = 60_000;

/** エディタの操作 (開く・ログイン・実行・保存) に見ておく分。既定のテストの枠と同じ。 */
const EDITING_BUDGET_MS = 30_000;

/** キャンバスを 1 色で塗るだけのスケッチ (1 行 — helpers.ts の作法)。 */
function solidSketch(color: string): string {
  return `function setup(){ createCanvas(240,150); background(${color}); noLoop(); }`;
}

/** ログインして、書ける状態のエディタを開く。 */
async function signedInEditor(page: Page): Promise<void> {
  await openEditor(page);
  await login(page);
  await openEditor(page);
}

/**
 * そのコードを流し込んで実行する。
 *
 * 画面が差し替わるのを待たずに返す (`thumbnail.spec.ts` と同じ)。すぐ保存すると、
 * 撮れる画像が**前の実行のもの**になることがある — 撮影は「今表示している文書」を撮り、
 * 差し替えは p5 の読み込みを待つため。ここで見るのは画像の中身ではなく、サムネイルが
 * 置かれて消えることなので、どちらの画像でも構わない。**「サムネイルが撮れないこと」を
 * この関数の後の保存に期待してはいけない** (下の `saveWithoutCapture`)。
 */
async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
}

/**
 * サムネイルが撮れない形で、今の中身を保存する。
 *
 * **止めてから保存する。** 停止は実行環境の 2 枚のフレームを空にするので、保存が
 * 着地したときに撮れる文書が無い。停止 (`stop`) と撮影 (`capture`) は同じ窓へ順に
 * 届くメッセージなので、読み込みの速さや保存のリクエストにかかる時間に依らない。
 *
 * 「canvas を作らないコードを実行して保存する」では決まらない。差し替えの前に保存が
 * 着地すると、まだ表示されている前の実行の canvas が新しい版のサムネイルとして撮れてしまう。
 */
async function saveWithoutCapture(page: Page): Promise<void> {
  // 実行中の ▶/■ は「停止」。押すと止まる (実行はしない)。
  await runButton(page).click();
  await expect(runButton(page)).toHaveAttribute("data-running", "false");
  await saveAgain(page);
}

/** cookie を持たない閲覧者として作品ページを開く。 */
async function openAsViewer(browser: Browser, sketchId: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}/${sketchId}`);
  return page;
}

/** 作品ページが出している og:image (無ければ null)。 */
async function ogImage(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector('head meta[property="og:image"]')
        ?.getAttribute("content") ?? null
  );
}

/** 作品ページが出している版。 */
async function shownRevision(page: Page): Promise<string> {
  const revision = await page
    .locator(".sketch-page")
    .getAttribute("data-revision");
  if (revision === null) throw new Error("作品ページに版がありません");
  return revision;
}

/** 撮影は保存の後を追いかけるので、前と違うサムネイルが出るまで開き直して待つ。 */
async function waitForThumbnail(
  page: Page,
  previous: string | null = null
): Promise<string> {
  await expect
    .poll(
      async () => {
        await page.reload();
        const url = await ogImage(page);
        return url !== null && url !== previous ? url : null;
      },
      { message: "サムネイルが作品ページに出ません", timeout: PAGE_WAIT_MS }
    )
    .not.toBeNull();

  const url = await ogImage(page);
  if (url === null) throw new Error("og:image が消えました");
  return url;
}

/** 回収を 1 回起こす (`wrangler dev --test-scheduled` が開くエンドポイント)。 */
async function runGc(page: Page): Promise<void> {
  const response = await page.request.get(`${WEB_ORIGIN}/__scheduled`);
  expect(response.status()).toBe(200);
}

/** そのサムネイルが配信から引けるか。R2 にあるかどうかがそのまま出る。 */
async function thumbnailStatus(page: Page, url: string): Promise<number> {
  const response = await page.request.get(url);
  return response.status();
}

/** 猶予を待ってから、そのサムネイルが消えるまで回収を起こす。 */
async function sweepUntilGone(page: Page, url: string): Promise<void> {
  await page.waitForTimeout(GRACE_WAIT_MS);

  await expect
    .poll(
      async () => {
        await runGc(page);
        return thumbnailStatus(page, url);
      },
      { timeout: SWEEP_WAIT_MS, intervals: [1_000] }
    )
    .toBe(404);
}

test.describe("古い版のサムネイルの回収", () => {
  test("保存し直すと、前の版のサムネイルは猶予の後に消え、今の版のサムネイルは残る", async ({
    page,
    browser,
  }) => {
    // 待ちの合計が既定の枠 (30 秒) を超える。上限を足し合わせて枠を決める (#72)。
    test.setTimeout(
      EDITING_BUDGET_MS + 2 * PAGE_WAIT_MS + GRACE_WAIT_MS + SWEEP_WAIT_MS
    );

    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));
    // 限定公開で足りる (カードは限定公開でも出る — ADR 0019 の決定 7)。新着の一覧を
    // 見るほかのテストに、この作品を混ぜない。
    const sketchId = await saveNewSketch(
      page,
      "回収: 絵を撮り直す作品",
      "unlisted"
    );

    const viewer = await openAsViewer(browser, sketchId);
    const first = await waitForThumbnail(viewer);
    expect(await thumbnailStatus(viewer, first)).toBe(200);

    await runSketch(page, solidSketch("0,0,255"));
    await saveAgain(page);
    const second = await waitForThumbnail(viewer, first);

    await sweepUntilGone(viewer, first);

    // 今の 1 枚は、同じ回収を何度通っても残る。
    expect(await thumbnailStatus(viewer, second)).toBe(200);
    await viewer.reload();
    expect(await ogImage(viewer)).toBe(second);

    await viewer.context().close();
  });

  test("撮れない版を保存しても、最後に撮れた 1 枚は残る", async ({
    page,
    browser,
  }) => {
    test.setTimeout(
      EDITING_BUDGET_MS + 3 * PAGE_WAIT_MS + GRACE_WAIT_MS + SWEEP_WAIT_MS
    );

    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));
    const sketchId = await saveNewSketch(
      page,
      "回収: 撮れない版がある作品",
      "unlisted"
    );

    const viewer = await openAsViewer(browser, sketchId);
    const first = await waitForThumbnail(viewer);
    expect(await thumbnailStatus(viewer, first)).toBe(200);

    await runSketch(page, solidSketch("0,0,255"));
    await saveAgain(page);
    const second = await waitForThumbnail(viewer, first);
    const capturedRevision = await shownRevision(viewer);

    // 書き換えて、実行せずに止めてから保存する。版は進むがサムネイルは撮れないので、
    // 作品の顔は**今の版より古い 1 枚**を指したままになる (ADR 0019 の決定 3)。
    await typeIntoEditor(page, solidSketch("0,255,0"));
    await saveWithoutCapture(page);
    await expect
      .poll(
        async () => {
          await viewer.reload();
          return shownRevision(viewer);
        },
        { message: "保存した版が作品ページに出ません", timeout: PAGE_WAIT_MS }
      )
      .not.toBe(capturedRevision);
    expect(await ogImage(viewer)).toBe(second);

    // 同じ作品の古いサムネイルが消えるところまで回す。**この作品に回収が回ってきた**ことの
    // 証拠になる — これが無いと、下の「残っている」が単に回収が来ていないだけでも通る。
    await sweepUntilGone(viewer, first);

    // 最後に撮れた 1 枚は、今の版のサムネイルでなくても、猶予を過ぎていても残る。
    expect(await thumbnailStatus(viewer, second)).toBe(200);
    await viewer.reload();
    expect(await shownRevision(viewer)).not.toBe(capturedRevision);
    expect(await ogImage(viewer)).toBe(second);

    await viewer.context().close();
  });
});
