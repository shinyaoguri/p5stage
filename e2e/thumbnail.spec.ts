/**
 * サムネイル (Phase 4-4 / ADR 0019、登録式は #891 / ADR 0134・0135)。
 *
 * 保存の着地で自動で撮るのは最初の 1 枚だけで、その後は作者が作品情報の「サムネイル」から
 * 撮影モードに入って選んだ 1 枚に替える。
 *
 * ここでしか確かめられないのは、**画素が別オリジンの iframe を越えて運ばれること**。
 * 撮るのは実行環境 (preview)、受け取るのは本体 (web)、配るのは配信ホスト
 * (assets) — 3 つのオリジンをまたぐので、単体テストでは形しか見られない。
 *
 * 確認は画素で行う。「200 が返った」ではなく **今動いているスケッチの描画であること**
 * まで見たいのと、canvas から画素を読めること自体が配信の CORS
 * (`Access-Control-Allow-Origin: *`) が効いている確認になるため。
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  captureOverlay,
  enterCaptureMode,
  login,
  openEditor,
  openInfoPanel,
  registerThumbnail,
  saveAgain,
  saveNewSketch,
  thumbnailButton,
  toasts,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 画素 1 つ (RGBA)。 */
type Pixel = [number, number, number, number];

const RED: Pixel = [255, 0, 0, 255];
const BLUE: Pixel = [0, 0, 255, 255];
const GREEN: Pixel = [0, 255, 0, 255];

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

/** そのコードを流し込んで実行する。 */
async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
}

/**
 * 作品ページが出している og:image (無ければ null)。
 *
 * ロケータで待たずに DOM を直接読む — **無いことを確かめる**のにも使うので、
 * 現れるまで待たれると 1 回ごとに待ち時間を積むことになる。
 */
async function ogImage(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector('head meta[property="og:image"]')
        ?.getAttribute("content") ?? null
  );
}

/** 作品ページに新しいサムネイルが出るまでの上限。 */
const THUMBNAIL_WAIT_MS = 30_000;

/**
 * 撮影は保存の後を追いかけるので、出るまで開き直して待つ。
 *
 * 作者以外の画面に出るのは、編集の区切りが付いてから。待つぶんだけテストの枠も延ばす
 * (`helpers.ts` の `waitForSeal` と同じ — #1389)。
 *
 * 待つ対象を「保存できた」ではなく **og:image が指す URL** にするのは、
 * 撮影 → 送信 → D1 → ページの表示までが揃って初めて意味を持つため。
 */
async function waitForThumbnail(
  page: Page,
  previous: string | null = null
): Promise<string> {
  test.setTimeout(test.info().timeout + THUMBNAIL_WAIT_MS);
  await expect
    .poll(
      async () => {
        await page.reload();
        const url = await ogImage(page);
        return url !== null && url !== previous ? url : null;
      },
      {
        message: "サムネイルが作品ページに出ません",
        timeout: THUMBNAIL_WAIT_MS,
      }
    )
    .not.toBeNull();

  const url = await ogImage(page);
  if (url === null) throw new Error("og:image が消えました");
  return url;
}

/**
 * その画像の中心の画素。
 *
 * ブラウザで読むのは、PNG の復号を自前で持たないため。配信が
 * `Access-Control-Allow-Origin: *` を返していないと canvas が汚染されて
 * `getImageData` が落ちるので、**CORS の確認も兼ねる**。
 */
async function centerPixel(page: Page, url: string): Promise<Pixel> {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(`読めません: ${src}`));
      image.src = src;
    });

    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("2d コンテキストがありません");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(
      Math.floor(image.naturalWidth / 2),
      Math.floor(image.naturalHeight / 2),
      1,
      1
    );
    return [data[0], data[1], data[2], data[3]] as [
      number,
      number,
      number,
      number,
    ];
  }, url);
}

/** 作品情報の「サムネイル」の行が出している画像の URL (無ければ null)。 */
async function rowImage(page: Page): Promise<string | null> {
  await openInfoPanel(page);
  const image = thumbnailButton(page).locator("img");
  return (await image.isVisible()) ? image.getAttribute("src") : null;
}

/** 「サムネイル」の行の下に出ている言葉 (入れない理由・案内)。 */
function rowNote(page: Page) {
  return page.locator("#sketch-thumbnail-note");
}

/** cookie を持たない閲覧者として作品ページを開く。 */
async function openAsViewer(browser: Browser, sketchId: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}/${sketchId}`);
  return page;
}

test.describe("サムネイル", () => {
  test("最初の保存で 1 枚が自動で付き、作品情報の「サムネイル」から撮ったコマに差し替わる", async ({
    page,
    browser,
  }) => {
    await signedInEditor(page);

    // この作品で送られたサムネイルを全部控える (自動 = `?auto=1` か、作者の登録か)。
    const uploads: { auto: boolean }[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const url = new URL(request.url());
      if (!/^\/api\/sketches\/[^/]+\/thumbnail$/.test(url.pathname)) return;
      uploads.push({ auto: url.searchParams.has("auto") });
    });

    await runSketch(page, solidSketch("255,0,0"));
    const sketchId = await saveNewSketch(page, "サムネイルの作品", "public");

    const viewer = await openAsViewer(browser, sketchId);
    const first = await waitForThumbnail(viewer);

    // 配信ホストから出ている (本体のオリジンでは配らない — ADR 0014)。
    expect(new URL(first).origin).not.toBe(WEB_ORIGIN);

    const response = await viewer.request.get(first);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/png");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");

    // 撮れているのは「今動いているスケッチ」の描画。識別子に撮影の印が付く (ADR 0134)。
    expect(await centerPixel(viewer, first)).toEqual(RED);
    expect(first).toMatch(/\/[0-9a-f]+~[0-9a-z]+\.png$/);
    // エディタの作品情報の行にも同じ 1 枚が出る。
    await expect.poll(() => rowImage(page)).toBe(first);

    // 保存し直しても自動では差し替えない (作者が選んだ 1 枚を上書きしない)。
    await runSketch(
      page,
      solidSketch("0,0,255") + '\nconsole.error("capture error");'
    );
    await saveAgain(page);

    // Esc で抜けられる。抜けたら撮らない。
    const overlay = await enterCaptureMode(page);
    await page.keyboard.press("Escape");
    await expect(overlay).toBeHidden();
    await expect(thumbnailButton(page)).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    // 覆いを押すと、そのコマ (青) が今の 1 枚になる。
    const registered = await registerThumbnail(page, "tap");
    await expect(page.locator("#thumbnail-capture-done")).toBeVisible();
    await expect(page.locator(".console-summary-error")).toHaveText(
      "capture error"
    );
    const gaps = await page.evaluate(() => {
      const rect = (id: string) =>
        document.getElementById(id)!.getBoundingClientRect();
      const done = rect("thumbnail-capture-done");
      return [
        rect("console").top - done.bottom,
        done.top - rect("editor").bottom,
      ];
    });
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
    const second = await waitForThumbnail(viewer, first);
    expect(second).toMatch(new RegExp(`/${registered}\\.png$`));
    expect(await centerPixel(viewer, second)).toEqual(BLUE);
    await expect.poll(() => rowImage(page)).toBe(second);

    // 自動で送ったのは最初の 1 回だけ。2 回目の保存の着地では撮っていない。
    expect(uploads).toEqual([{ auto: true }, { auto: false }]);

    // 前の 1 枚は上書きされない (鍵が撮るたびに不変)。消えるのは差し替わってから
    // 猶予を過ぎた後で、登録の経路では消さない (ADR 0036・0134)。
    expect(await centerPixel(viewer, first)).toEqual(RED);

    await viewer.context().close();
  });

  test("実行の表示が撮影より遅れても、前の実行の描画を撮らない (#223)", async ({
    page,
    browser,
  }) => {
    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));
    const sketchId = await saveNewSketch(page, "遅れて出る作品", "public");
    const viewer = await openAsViewer(browser, sketchId);
    const first = await waitForThumbnail(viewer);
    expect(await centerPixel(viewer, first)).toEqual(RED);

    // p5 の取得を遅らせ、新しい実行が表に出る前に撮影モードで押す。ランナーは
    // 新しい実行を裏のフレームで読み込むので、その間の表は前の実行 (赤) のまま。
    await page.context().route("https://cdn.jsdelivr.net/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await route.continue();
    });
    await runSketch(page, solidSketch("0,0,255"));
    await saveAgain(page);
    await registerThumbnail(page);

    // 撮れるのは新しい実行が出てから。前の実行の描画 (赤) を新しい版の顔にしない。
    const second = await waitForThumbnail(viewer, first);
    expect(await centerPixel(viewer, second)).toEqual(BLUE);

    await viewer.context().close();
  });

  test("保存していない変更がある間と、保存した版を実行していない間は撮影モードに入れない (#334)", async ({
    page,
    browser,
  }) => {
    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));
    const sketchId = await saveNewSketch(
      page,
      "書き換えて保存した作品",
      "public"
    );
    const viewer = await openAsViewer(browser, sketchId);
    const first = await waitForThumbnail(viewer);
    expect(await centerPixel(viewer, first)).toEqual(RED);

    // 青に書き換えただけ (保存していない)。サムネイルは保存した版に付くので入れない。
    await typeIntoEditor(page, solidSketch("0,0,255"));
    await openInfoPanel(page);
    await expect(thumbnailButton(page)).toBeDisabled();
    await expect(rowNote(page)).toContainText("保存していない変更");

    // **実行せずに**保存した。画面に出ているのは赤のままなので、まだ入れない。
    await page.keyboard.press("Escape");
    await saveAgain(page);
    await openInfoPanel(page);
    await expect(thumbnailButton(page)).toBeDisabled();
    await expect(rowNote(page)).toContainText("実行すると");
    await expect(captureOverlay(page)).toBeHidden();

    // 保存した版を実行すれば入れて、撮れるのはその版の描画 (青)。
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+Enter");
    await registerThumbnail(page);
    const second = await waitForThumbnail(viewer, first);
    expect(await centerPixel(viewer, second)).toEqual(BLUE);
    // 何も言わずに断ってはいない (入れない理由は行の下に出し、トーストは撮った後の失敗だけ)。
    await expect(toasts(page, "error")).toHaveCount(0);

    await viewer.context().close();
  });

  test("撮ったときの見え方が絵と一緒に残り、一覧のカードに渡る (ADR 0040)", async ({
    page,
    browser,
  }) => {
    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));

    // 動くサムネイルがあるカードは動画で動きを見せ、見え方を持たない (ADR 0042)。区切りを
    // 待つ間 (#679) に動画が着地するので、ここでは上げさせない。
    await page.route(/\/api\/sketches\/[^/]+\/motion/, (route) =>
      route.abort()
    );
    const upload = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        /\/api\/sketches\/[^/]+\/thumbnail\?/.test(request.url())
    );
    const title = `見え方の作品 ${Date.now()}`;
    const sketchId = await saveNewSketch(page, title, "public");
    // 一覧のカードに出るのは編集の回の区切りの後 (#679)。
    await waitForSeal(page, sketchId);

    // 寸法は画素ではなく CSS ピクセル (pixelDensity に左右されない)。文書の大きさは
    // エディタの実行面の大きさなので、正の整数であることだけを見る。
    const layout = new URL((await upload).url()).searchParams.get("layout");
    expect(layout).toMatch(/^[1-9]\d*,[1-9]\d*,-?\d+,-?\d+,240,150$/);

    // 台帳に残り、作者のページのカードが同じ値を持つ。
    const viewer = await (await browser.newContext()).newPage();
    const card = viewer.locator("a.card", { hasText: title });
    await expect
      .poll(
        async () => {
          await viewer.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}`);
          return card.getAttribute("data-play-layout");
        },
        { message: "見え方がカードに出ません", timeout: 30_000 }
      )
      .toBe(layout);

    await viewer.context().close();
  });

  test("WEBGL のスケッチも撮れる", async ({ page, browser }) => {
    // WebGL の描画バッファは、既定では合成の後に捨てられる (読むと空になる)。
    // p5 が `preserveDrawingBuffer: true` で作っていることに乗っているので、
    // **実際に読めることを実物で押さえる**。
    await signedInEditor(page);
    await runSketch(
      page,
      "function setup(){ createCanvas(240,150,WEBGL); background(0,255,0); noLoop(); }"
    );
    const sketchId = await saveNewSketch(page, "WEBGL の作品", "public");

    const viewer = await openAsViewer(browser, sketchId);
    const url = await waitForThumbnail(viewer);
    expect(await centerPixel(viewer, url)).toEqual(GREEN);

    await viewer.context().close();
  });

  test("過去の版のページはカードを出さない", async ({ page, browser }) => {
    await signedInEditor(page);
    await runSketch(page, solidSketch("255,0,0"));
    const sketchId = await saveNewSketch(page, "版が 2 つある作品", "public");

    const viewer = await openAsViewer(browser, sketchId);
    await waitForThumbnail(viewer);
    const oldRevision = await viewer
      .locator(".sketch-page")
      .getAttribute("data-revision");
    expect(oldRevision).not.toBeNull();

    await runSketch(page, solidSketch("0,0,255"));
    await saveAgain(page);
    // 前の版が過去の版になるのは、新しい版に区切りが付いた後 (#679)。
    await waitForSeal(page, sketchId);
    await waitForThumbnail(viewer);

    // 過去の版は `noindex` で近似重複を並べない方針 (ADR 0016)。カードも作らない。
    await viewer.goto(
      `${WEB_ORIGIN}/@${FAKE_VIEWER.login}/${sketchId}?rev=${oldRevision ?? ""}`
    );
    await expect(viewer.locator(".sketch-past")).toBeVisible();
    expect(await ogImage(viewer)).toBeNull();

    await viewer.context().close();
  });
});
