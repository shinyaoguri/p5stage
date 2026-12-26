/**
 * 作業中だけの画像を、コレクションのページのタイルに出す (#919 / ADR 0144)。
 *
 * 確かめる約束:
 *
 * - 見せ合うコレクションに出した作品をエディタで開くと、初めてなら案内が出る。閉じてから撮り始め、
 *   **開いたままのコレクションのページ**が引き直して作業中のタイルと画像を出す。保存し直せば
 *   新しい画像に替わる。画像は作品の絵そのもの (色で見る)
 * - 保存していない中身は撮らない
 * - 配るのは所属者だけ。公開作品でも、ログインしていない人・所属していない人には届かない
 * - 帯のボタンで止めると画像だけがすぐ消え、作業中の札は残る。止めたことは再読み込みしても続く。
 *   エディタを閉じると札も画像も消える
 *
 * 権限・期限・削除の細かい表は単体テスト (`live-frame-api.test.ts`) が固定している。
 * 引き直し (30 秒ごと) は `page.clock` で進める。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  expectGeneration,
  login,
  openEditor,
  openShareMenu,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import {
  addCollection,
  addOwn,
  createStudioAsHost,
  entry,
  freshLogin,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

const COLLECTION = "画像を見せ合うお題";
/** 引き直しの間隔 (30 秒) とそのずらし幅 (1 割) を越える長さ。 */
const REFRESH_MS = 34_000;

/** エディタの中から動かし直すキー。帯のボタンは、動いている間は止める側に替わる。 */
const RUN_KEY = "ControlOrMeta+Enter";

const solid = (color: string) =>
  `function setup(){ createCanvas(100,100); background(${color}); noLoop(); }`;

const frameUrl = (sketchId: string) =>
  `${WEB_ORIGIN}/api/sketches/${sketchId}/live-frame`;

/** 画像が届いた (204) ことを待つ。操作の前に呼ぶ。 */
function uploaded(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/live-frame?rev=") &&
      response.status() === 204,
    { timeout: 45_000 }
  );
}

/** タイルに重ねた画像の、真ん中の色。 */
function frameColor(page: Page, title: string): Promise<number[]> {
  return entry(page, COLLECTION, title)
    .locator("img[data-live-frame]")
    .evaluate((image: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("2d context がありません");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(
        Math.floor(canvas.width / 2),
        Math.floor(canvas.height / 2),
        1,
        1
      );
      // JPEG なので端数がずれる。強い / 弱いだけを見る。
      return [...data].slice(0, 3).map((value) => Math.round(value / 64));
    });
}

const RED = [4, 0, 0];
const BLUE = [0, 0, 4];

test("作業中の画像が開いたままのコレクションのページに出て、所属者にだけ届き、止めると消える", async ({
  page,
  browser,
  playwright,
}) => {
  test.slow();
  const anonymous = await playwright.request.newContext();
  const id = await createStudioAsHost(page, {
    title: `E2E 作業中の画像 ${Date.now()}`,
  });
  await addCollection(page, { title: COLLECTION, shareWork: true });
  const invite = await inviteUrl(page);

  const author = await memberContext(browser, freshLogin());
  const outsider = await memberContext(browser, freshLogin());
  try {
    const member = await author.newPage();
    await joinAsMember(member, id, invite);
    const title = "画像で見せるお題";
    await openEditor(member);
    await typeIntoEditor(member, solid("255,0,0"));
    const sketchId = await saveNewSketch(member, title, "public");
    await gotoStudio(member, id);
    await addOwn(member, COLLECTION, { id: sketchId, title });

    // 主催は、作者が書き始める前からページを開いている。
    await page.clock.install();
    await gotoCollection(page, COLLECTION);
    const tile = entry(page, COLLECTION, title);
    const frame = tile.locator("img[data-live-frame]");
    await expect(tile).toBeVisible();
    await expect(tile).not.toHaveAttribute("data-working");

    const editor = await author.newPage();
    const posts: string[] = [];
    editor.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/live-frame"))
        posts.push(request.url());
    });
    await editor.goto(`/edit?sketch=${sketchId}`);
    const root = editor.locator("#editor-root");
    await expect(root).toHaveAttribute("data-broadcast", "connected");

    // 初めての案内。誰に見えるかと、カメラの映像も映ることを言う。読み終えるまで送らない。
    const notice = editor.locator("#live-frame-notice");
    await expect(notice).toContainText("スタジオの所属者に見えます");
    await expect(notice).toContainText("カメラの映像");
    const toggle = editor.locator("#live-frame-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("data-state", "on");
    await expectGeneration(editor, 1);
    expect(posts).toEqual([]);
    const first = uploaded(editor);
    await editor.locator("#live-frame-notice-ok").click();
    await expect(notice).toBeHidden();
    await first;

    // 開いたままのページが引き直して、札と画像を出す。
    await page.clock.runFor(REFRESH_MS);
    await expect(tile).toHaveAttribute("data-working");
    await expect(frame).toBeVisible();
    await expect(tile.locator("[data-live-frame-at]")).toContainText(/\d:\d\d/);
    expect(await frameColor(page, title)).toEqual(RED);

    // 公開作品でも、配るのは所属者だけ。
    const served = await page.request.get(frameUrl(sketchId));
    expect(served.status()).toBe(200);
    expect(served.headers()["cache-control"]).toBe("private, no-store");
    expect(served.headers()["content-type"]).toBe("image/jpeg");
    expect((await anonymous.get(frameUrl(sketchId))).status()).toBe(401);
    const stranger = await outsider.newPage();
    await openEditor(stranger);
    await login(stranger);
    expect((await stranger.request.get(frameUrl(sketchId))).status()).toBe(404);

    // 書き換えて動かす (保存も走る) と、次の引き直しで新しい画像に替わる。
    const second = uploaded(editor);
    await replaceEditorContent(editor, solid("0,0,255"));
    await editor.keyboard.press(RUN_KEY);
    await second;
    await page.clock.runFor(REFRESH_MS);
    await expect.poll(() => frameColor(page, title)).toEqual(BLUE);
    await expect(frame).toHaveCount(1);

    // 帯のボタンで画像だけを止める。すぐ配られなくなり、作業中の札は残る。
    await editor.locator("#editor .view-lines").click();
    await editor.keyboard.press("ArrowLeft");
    await expect(editor.locator(".chrome")).toHaveCSS("opacity", "0.19");
    await expect(editor.locator(".editor-bar-start")).toHaveCSS("opacity", "1");
    await expect(toggle).toHaveCSS("opacity", "1");
    await toggle.click();
    await expect(toggle).toHaveAttribute("data-state", "off");
    await expect
      .poll(async () => (await page.request.get(frameUrl(sketchId))).status())
      .toBe(404);
    await page.clock.runFor(REFRESH_MS);
    await expect(frame).toHaveCount(0);
    await expect(tile).toHaveAttribute("data-working");

    // 止めたことはタブに覚える。戻せば、案内は出さずに撮り始める。
    await editor.reload();
    await expect(root).toHaveAttribute("data-broadcast", "connected");
    await expect(toggle).toHaveAttribute("data-state", "off");
    const resumed = uploaded(editor);
    await toggle.click();
    await expect(notice).toBeHidden();
    await resumed;
    expect((await page.request.get(frameUrl(sketchId))).status()).toBe(200);

    // エディタを閉じると、画像も札も消える。
    await editor.close();
    await expect
      .poll(async () => (await page.request.get(frameUrl(sketchId))).status(), {
        timeout: 30_000,
      })
      .toBe(404);
    await page.clock.runFor(REFRESH_MS);
    await expect(tile).not.toHaveAttribute("data-working");
    await expect(frame).toHaveCount(0);
  } finally {
    await author.close();
    await outsider.close();
    await anonymous.dispose();
  }
});

test("保存していない中身は撮らず、案内から断れば送らない", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E 作業中の画像を撮らない ${Date.now()}`,
  });
  await addCollection(page, { title: COLLECTION, shareWork: true });
  const invite = await inviteUrl(page);
  const context = await memberContext(browser, freshLogin());
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    const title = "保存の前を見せないお題";
    await openEditor(member);
    await typeIntoEditor(member, solid("255,0,0"));
    const sketchId = await saveNewSketch(member, title, "public");
    await gotoStudio(member, id);
    await addOwn(member, COLLECTION, { id: sketchId, title });

    const posts: string[] = [];
    context.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/live-frame"))
        posts.push(request.url());
    });

    // 案内の「この回は撮らない」。何も送らず、切り替えは止めた側になる。
    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    const toggle = editor.locator("#live-frame-toggle");
    await editor.locator("#live-frame-notice-off").click();
    await expect(toggle).toHaveAttribute("data-state", "off");

    // 保存が通らない間に、書き換えた中身を動かしてから見せ始める。
    const saves = `**/api/sketches/${sketchId}/files`;
    await editor.route(saves, (route) =>
      route.request().method() === "PUT" ? route.abort() : route.fallback()
    );
    await replaceEditorContent(editor, solid("0,0,255"));
    await editor.keyboard.press(RUN_KEY);
    await expectGeneration(editor, 2);
    await toggle.click();
    await expect(toggle).toHaveAttribute("data-state", "on");
    // 撮るまでの待ち (2 秒) を越えても送らない。送らないことは待って見るしかない。
    await editor.waitForTimeout(4_000);
    expect(posts).toEqual([]);

    // 保存が通れば、その版を撮る。
    await editor.unroute(saves);
    const sent = uploaded(editor);
    await saveAgain(editor);
    await sent;
    await gotoCollection(page, COLLECTION);
    await expect(
      entry(page, COLLECTION, title).locator("img[data-live-frame]")
    ).toBeVisible();
    expect(await frameColor(page, title)).toEqual(BLUE);

    // 「この回はスタジオに見せない」(#859) でも画像は消え、切り替えも下がる。
    await openShareMenu(editor);
    await editor.locator("#share-studio-share").click();
    await expect(toggle).toBeHidden();
    await expect
      .poll(async () => (await page.request.get(frameUrl(sketchId))).status())
      .toBe(404);
  } finally {
    await context.close();
  }
});
