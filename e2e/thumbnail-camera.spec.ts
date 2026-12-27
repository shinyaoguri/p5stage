/**
 * カメラを使った実行では、最初のサムネイルを自動で登録しない (#1047 / ADR 0134 の追記)。
 *
 * 公開作品の最初の 1 枚は一覧で誰にでも見えるので、作者や周囲の人が意図せず写り込むのを防ぐ。
 *
 * 確かめる約束:
 *
 * - `createCapture(VIDEO)` する作品を保存しても、静止画も動きも送らない。一覧のカードは画像の
 *   無い作品の代替表示になる。作者が撮影モードで選べば登録できる
 * - 静止画を撮った後にカメラを使い始めた実行は、続く動きを送らない
 * - マイクだけを使う作品は、今までどおり自動で登録する
 *
 * 入力の組み合わせごとの判断は単体テスト (`thumbnail-uploader.test.ts`・`motion-uploader.test.ts`)
 * が固定している。ここで見るのは、使った入力の知らせが別オリジンのランナーをまたいで届くこと。
 * 何も使わない作品の自動の登録は `thumbnail.spec.ts`・`motion-thumbnail.spec.ts` が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { offlineLaunch } from "./browser";
import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  expectGeneration,
  login,
  openEditor,
  registerThumbnail,
  replaceEditorContent,
  saveNewSketch,
  waitForSeal,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

test.use({
  launchOptions: offlineLaunch([
    // 実デバイスの代わり。カメラの映像が実際に描かれる状態で確かめる。
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ]),
  permissions: ["camera", "microphone"],
});

/** 映像を加工して描く作品。元の映像をそのまま出していなくても、自動では登録しない。 */
const CAMERA_SKETCH =
  "let video; function setup(){ createCanvas(100,100); video = createCapture(VIDEO); video.hide(); } function draw(){ image(video, 0, 0, 100, 100); filter(INVERT); }";
const MICROPHONE_SKETCH =
  "function setup(){ createCanvas(100,100); createCapture(AUDIO); } function draw(){ background(frameCount % 255, 80, 160); }";
/** 最初は何も使わない作品。カメラはテストが後から使い始める。 */
const MOVING_SKETCH =
  "function setup(){ createCanvas(100,100); } function draw(){ background(frameCount % 255, 80, 160); }";

type Kind = "thumbnail" | "motion";

/** 送ったサムネイル (静止画・動き) を、自動か作者の登録かと一緒に集める。 */
function collectUploads(page: Page): { kind: Kind; auto: boolean }[] {
  const uploads: { kind: Kind; auto: boolean }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const url = new URL(request.url());
    const kind = /^\/api\/sketches\/[^/]+\/(thumbnail|motion)$/.exec(
      url.pathname
    )?.[1];
    if (kind === undefined) return;
    uploads.push({ kind: kind as Kind, auto: url.searchParams.has("auto") });
  });
  return uploads;
}

/**
 * ランナーが返した撮影の答えの `media` を、届いた順に覚えさせる。本体の画面では撮影の答えを
 * 外から読む経路が無いので、メッセージを横で聞く。
 */
async function recordAnswers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: { type: unknown; media: unknown }[] = [];
    Object.assign(window, { __captureAnswers: seen });
    window.addEventListener("message", (event) => {
      const message = (
        event.data as { message?: { type?: unknown; media?: unknown } } | null
      )?.message;
      if (message?.type === "thumbnail" || message?.type === "motion")
        seen.push({ type: message.type, media: message.media ?? null });
    });
  });
}

function answers(page: Page): Promise<unknown[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __captureAnswers: unknown[] }).__captureAnswers
  );
}

/** ログインし、コードを実行して、公開で保存する。作品の ID を返す。 */
async function savePublic(
  page: Page,
  code: string,
  title: string
): Promise<string> {
  await openEditor(page);
  await login(page);
  await replaceEditorContent(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
  return saveNewSketch(page, title, "public");
}

/** 表示中のスケッチの文書 (canvas のある方のフレーム) で、カメラを使い始める。 */
async function startCamera(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if ((await frame.locator("canvas").count()) === 0) continue;
    await frame.evaluate(async () => {
      await navigator.mediaDevices.getUserMedia({ video: true });
    });
    return;
  }
  throw new Error("表示中のスケッチが見つかりません");
}

test("カメラを使う作品は自動で登録せず、作者が撮影モードで選べば登録できる", async ({
  page,
  browser,
}) => {
  test.slow();
  const uploads = collectUploads(page);
  await recordAnswers(page);
  const title = `カメラの作品 ${Date.now()}`;
  const sketchId = await savePublic(page, CAMERA_SKETCH, title);

  // 保存の着地で撮った (過程の静止画と同じ撮影)。ランナーはカメラを使ったと答える。
  await expect
    .poll(() => answers(page), { timeout: 15_000 })
    .toContainEqual({ type: "thumbnail", media: ["camera"] });
  // 撮れた画像を捨てたことは、待って見るしかない (送るなら答えのすぐ後に出る)。
  await page.waitForTimeout(3_000);
  expect(uploads).toEqual([]);

  // 一覧のカードは画像の無い作品の代替表示になる。
  await waitForSeal(page, sketchId);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`${WEB_ORIGIN}/@${FAKE_VIEWER.login}`);
  const card = viewer.locator("a.card", { hasText: title });
  await expect(card.locator(".thumb-placeholder")).toBeVisible();
  await viewer.context().close();

  // 作者が選んだ 1 枚は、カメラを使っていても登録できる。
  await registerThumbnail(page);
  expect(uploads).toEqual([{ kind: "thumbnail", auto: false }]);
});

test("静止画の後にカメラを使い始めたら、続く動きは自動で登録しない", async ({
  page,
}) => {
  test.slow();
  const uploads = collectUploads(page);
  await recordAnswers(page);
  // 静止画が置けた応答をエディタが受け取る前に、カメラを使い始める (動きはこの後に撮る)。
  await page.route(/\/api\/sketches\/[^/]+\/thumbnail\?/, async (route) => {
    const response = await route.fetch();
    await startCamera(page);
    await route.fulfill({ response });
  });
  await savePublic(page, MOVING_SKETCH, `後からカメラ ${Date.now()}`);

  await expect
    .poll(() => answers(page), { timeout: 30_000 })
    .toContainEqual({ type: "motion", media: ["camera"] });
  await page.waitForTimeout(3_000);
  expect(uploads).toEqual([{ kind: "thumbnail", auto: true }]);
});

test("マイクだけを使う作品は、今までどおり自動で登録する", async ({ page }) => {
  test.slow();
  const uploads = collectUploads(page);
  await recordAnswers(page);
  await savePublic(page, MICROPHONE_SKETCH, `マイクの作品 ${Date.now()}`);

  await expect
    .poll(() => uploads, { timeout: 30_000 })
    .toEqual([
      { kind: "thumbnail", auto: true },
      { kind: "motion", auto: true },
    ]);
  expect(await answers(page)).toContainEqual({
    type: "thumbnail",
    media: ["microphone"],
  });
});
