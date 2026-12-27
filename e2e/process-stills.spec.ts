/**
 * 編集の回ごとの静止画 (#447 の段 2 / #1042 / ADR 0156 決定 5・6)。
 *
 * 確かめる約束:
 *
 * - **カメラを使った実行の分は送らない。** 作品がカメラを使い始めたことはスケッチの文書 →
 *   ランナー → 撮影の答え (`thumbnail` の `media`) → エディタと伝わり、エディタは撮れた画像を
 *   捨てる
 * - 同じタブでカメラを使わない版に替えて保存すれば、その版を撮って静止画の受け口へ送り、
 *   受け取られる (204)。使った入力は文書ごとに数え直す
 *
 * 間引き・回の数え方・権限の表は単体テスト (`stills.test.ts`) が、撮る間隔と送る条件は
 * `still-sender.test.ts` が固定している。ここで見るのは、別オリジンのランナーをまたぐ知らせの
 * 経路が実ブラウザでつながっていること。
 */

import { expect, test, type Page } from "@playwright/test";

import { offlineLaunch } from "./browser";
import {
  expectGeneration,
  login,
  openEditor,
  replaceEditorContent,
  saveNewSketch,
} from "./helpers";

test.use({
  launchOptions: offlineLaunch([
    // 実デバイスの代わり。カメラの映像が実際に描かれる状態で確かめる。
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ]),
  permissions: ["camera"],
});

/** エディタの中から動かし直すキー。帯のボタンは、動いている間は止める側に替わる。 */
const RUN_KEY = "ControlOrMeta+Enter";

const CAMERA_SKETCH =
  "let video; function setup(){ createCanvas(100,100); video = createCapture(VIDEO); video.hide(); } function draw(){ image(video, 0, 0, 100, 100); }";
const PLAIN_SKETCH =
  "function setup(){ createCanvas(100,100); background(255,0,0); noLoop(); }";

/** 静止画を送った URL を集める。 */
function collectPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/stills?rev="))
      posts.push(request.url());
  });
  return posts;
}

/**
 * ランナーが返した撮影の答えの `media` を、届いた順に覚えさせる。本体の画面では撮影の答えを
 * 外から読む経路が無いので、メッセージを横で聞く。
 */
async function recordCaptureMedia(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    Object.assign(window, { __captureMedia: seen });
    window.addEventListener("message", (event) => {
      const message = (
        event.data as { message?: { type?: unknown; media?: unknown } } | null
      )?.message;
      if (message?.type === "thumbnail") seen.push(message.media ?? null);
    });
  });
}

function captureMedia(page: Page): Promise<unknown[]> {
  return page.evaluate(
    () => (window as unknown as { __captureMedia: unknown[] }).__captureMedia
  );
}

test("カメラを使った実行の静止画は送らず、使わない版に替えれば送る", async ({
  page,
}) => {
  test.slow();
  const posts = collectPosts(page);
  await recordCaptureMedia(page);

  await openEditor(page);
  await login(page);
  await replaceEditorContent(page, CAMERA_SKETCH);
  await page.keyboard.press(RUN_KEY);
  await expectGeneration(page, 2);
  await saveNewSketch(page, `E2E 過程の静止画 ${Date.now()}`, "unlisted");

  // 保存の着地で撮った。ランナーはカメラを使ったと答え、エディタは送らない。
  await expect
    .poll(() => captureMedia(page), { timeout: 15_000 })
    .toContainEqual(["camera"]);
  // 撮れた画像を捨てたことは、待って見るしかない (送るなら答えのすぐ後に出る)。
  await page.waitForTimeout(3_000);
  expect(posts).toEqual([]);

  // カメラを使わない版に替えて動かす (保存済みの作品は動かすと保存も走る)。前の撮影から
  // 30 秒の間隔を空けてから撮る。
  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/stills?rev=") &&
      response.status() === 204,
    { timeout: 60_000 }
  );
  await replaceEditorContent(page, PLAIN_SKETCH);
  await page.keyboard.press(RUN_KEY);
  await expectGeneration(page, 3);
  await sent;

  // 送ったのは替えた版の 1 枚だけで、その撮影の答えは何も使っていない。
  expect(posts).toHaveLength(1);
  expect((await captureMedia(page)).at(-1)).toEqual([]);
});
