/**
 * 動くサムネイル (#268 / ADR 0042)。
 *
 * ここでしか確かめられないのは、**録画が別オリジンの iframe を越えて運ばれ、一覧の
 * カードで実際に再生されること**。撮るのは実行環境 (preview) の `MediaRecorder`、
 * 受け取るのは本体 (web)、配るのは配信ホスト (assets) — 3 つのオリジンをまたぐ。
 *
 * 録れる形式 (MP4 / WebM) はブラウザ次第なので、形式は 2 つのどちらかであることだけを
 * 見る。形式の選び方と署名の確かめは単体テストが見る。
 *
 * 自動で撮るのは公開作品で動画がまだ無いときだけであること・形式の取り違えは単体テスト
 * (`motion-uploader.test.ts` / `thumbnail.test.ts` / `thumbnail-store.test.ts`) が見る。
 * 作者が撮影モードの長押しで撮る道 (#891 / ADR 0135) は、公開範囲を問わないことをここで見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  enterCaptureMode,
  login,
  openEditor,
  registrationResponse,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 毎フレーム色が変わる (= 動いている) スケッチ (1 行 — helpers.ts の作法)。 */
const MOVING_SKETCH =
  "function setup(){ createCanvas(240,150); } function draw(){ background(frameCount % 255, 80, 160); }";

/** ログインして、書ける状態のエディタを開く。 */
async function signedInEditor(page: Page): Promise<void> {
  await openEditor(page);
  await login(page);
  await openEditor(page);
}

test.describe("動くサムネイル", () => {
  test("公開作品を最初に保存すると数秒の動画が撮られ、一覧のカードで再生される", async ({
    page,
    browser,
  }) => {
    // 保存 → 静止画 → 2 秒の撮影 → 送信 → 一覧での再生までを通すので、既定より長く取る。
    test.setTimeout(90_000);
    await signedInEditor(page);
    await typeIntoEditor(page, MOVING_SKETCH);
    await page.keyboard.press("ControlOrMeta+Enter");

    // 最初の静止画が置けた後に撮る (撮影 2 秒 + 送信)。
    const upload = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/sketches\/[^/]+\/motion\?/.test(response.url()),
      { timeout: 30_000 }
    );
    const title = `動く作品 ${Date.now()}`;
    await saveNewSketch(page, title, "public");

    const response = await upload;
    expect(response.status()).toBe(201);
    const mime = response.request().headers()["content-type"] ?? "";
    expect(["video/mp4", "video/webm"]).toContain(mime);
    const extension = mime === "video/mp4" ? "mp4" : "webm";

    // 作者のページのカードに動画が出る。静止画は poster として残る。
    const viewer = await (await browser.newContext()).newPage();
    const card = viewer.locator("a.card", { hasText: title });
    const video = card.locator("video[data-card-motion]");
    await expect
      .poll(
        async () => {
          await viewer.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}`);
          return video.count();
        },
        { message: "カードに動画が出ません", timeout: 30_000 }
      )
      .toBe(1);

    const src = await video.getAttribute("src");
    // 識別子は版と撮影の印 (ADR 0134)。
    expect(src).toMatch(
      new RegExp(`/t/[^/]+/[0-9a-f]+~[0-9a-z]+\\.${extension}$`)
    );
    // 配信ホストから出ている (本体のオリジンでは配らない — ADR 0014)。
    expect(new URL(src ?? "").origin).not.toBe(WEB_ORIGIN);
    expect(await video.getAttribute("poster")).toMatch(/\.png$/);

    // 動画のあるカードはホバー再生しない (iframe の費用を払わない)。
    expect(await card.getAttribute("data-play-sketch")).toBeNull();

    // 配信は申告どおりの形式で、範囲の要求に 206 で答える (`<video>` が範囲で取りに来る)。
    const whole = await viewer.request.get(src ?? "");
    expect(whole.status()).toBe(200);
    expect(whole.headers()["content-type"]).toBe(mime);
    expect(whole.headers()["x-content-type-options"]).toBe("nosniff");
    const part = await viewer.request.get(src ?? "", {
      headers: { Range: "bytes=0-3" },
    });
    expect(part.status()).toBe(206);
    expect(part.headers()["content-range"]).toMatch(/^bytes 0-3\/\d+$/);
    expect((await part.body()).length).toBe(4);

    // 画面に出ているので、音無しで再生が進む。
    await expect
      .poll(
        () =>
          video.evaluate((element: HTMLVideoElement) =>
            !element.paused && element.currentTime > 0 ? "playing" : "still"
          ),
        { message: "動画が再生されません", timeout: 15_000 }
      )
      .toBe("playing");
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.muted)
    ).toBe(true);

    // 動きを減らす設定に変えたら止める。
    await viewer.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(true);
    await viewer.context().close();

    // 最初から動きを減らす設定なら、再生を始めない (poster のまま)。
    const calm = await (
      await browser.newContext({ reducedMotion: "reduce" })
    ).newPage();
    await calm.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}`);
    const calmVideo = calm
      .locator("a.card", { hasText: title })
      .locator("video[data-card-motion]");
    await expect(calmVideo).toHaveCount(1);
    await calm.waitForTimeout(1000);
    expect(
      await calmVideo.evaluate(
        (element: HTMLVideoElement) =>
          element.paused && element.currentTime === 0
      )
    ).toBe(true);
    await calm.context().close();
  });
  test("撮影モードで長押しすると、限定公開の作品でもその動きと押したコマを登録できる (#891)", async ({
    page,
  }) => {
    // 長押しの確定 (0.4 秒) + 2 秒の撮影 + 送信を通すので、既定より長く取る。
    test.setTimeout(60_000);
    await signedInEditor(page);
    await typeIntoEditor(page, MOVING_SKETCH);
    await page.keyboard.press("ControlOrMeta+Enter");
    await saveNewSketch(page, `長押しの作品 ${Date.now()}`, "unlisted");

    const overlay = await enterCaptureMode(page);
    const still = registrationResponse(page, "thumbnail");
    const motion = registrationResponse(page, "motion");
    const box = await overlay.boundingBox();
    if (box === null) throw new Error("撮影モードの覆いが見えていません");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // 長押しと決まったら、その瞬間から動きを撮る。経過が出る。
    await expect(overlay).toHaveAttribute("data-state", "recording");
    await expect(overlay.locator(".thumbnail-capture-meta")).toContainText(
      "/ 2.0 秒"
    );
    await page.mouse.up();

    // 押した瞬間のコマと、動きの両方を登録する (カードは静止画を動画の poster にする)。
    expect((await still).status()).toBe(201);
    const response = await motion;
    expect(response.status()).toBe(201);
    expect(["video/mp4", "video/webm"]).toContain(
      response.request().headers()["content-type"] ?? ""
    );
    await expect(overlay).toBeHidden();
    await expect(page.locator("#thumbnail-capture-done")).toContainText("動き");
  });
});
