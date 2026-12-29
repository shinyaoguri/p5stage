/** 画面の証跡: ライブ。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect } from "@playwright/test";

import { FAKE_VIEWER } from "../fake-github/viewer";
import {
  login,
  loginAsSecondViewer,
  openEditor,
  openShareMenu,
  saveNewSketch,
  startLive,
  typeIntoEditor,
  wakeSketchCards,
} from "../helpers";
import { WEB_ORIGIN } from "../origins";
import { captureFor, settle, type ShotArea } from "./capture";
import { test } from "./steady";

const SHOTS = [
  {
    file: "live-editor-top.png",
    caption: "インスペクタの共有欄に表示するライブの印",
  },
  {
    file: "share-menu.png",
    caption:
      "エディタの「共有」— 公開範囲・URL・別の窓で見る・スタジオへ出す・ライブ・リアクションの受け付け (ADR 0110 決定 2)",
  },
  {
    file: "share-menu-live-unavailable.png",
    caption:
      "エディタの「共有」— 公開の段階がライブの配信を許していないとき (「ライブを始める」は押せず、理由を出す #1182)",
  },
  { file: "live-card.png", caption: "ライブ — 一覧のカードの印 (検索)" },
  {
    file: "live-sketch-page.png",
    caption: "ライブ — 作品ページの帯の琥珀の印 (点滅する点と「ライブ」#466)",
  },
  {
    file: "live-shelf.png",
    caption: "ライブ — トップの「いま作っています」の棚 (ヒーローの直下)",
  },
  {
    file: "live-viewers-editor-top.png",
    caption: "インスペクタのライブ閲覧者数 (2 人が作品ページを開いている)",
  },
  {
    file: "live-viewers-sketch-page.png",
    caption:
      "ライブの閲覧者数 — 作品ページの帯の「ライブ」の印の中 (見ている本人を含めて 2)",
  },
  {
    file: "live-reactions-editor.png",
    caption:
      "ライブのリアクション — エディタ (操作列の受け付けのスイッチがオン。届いたリアクションが右端に送り主付きで出て消える)",
  },
  {
    file: "live-reactions-sketch-page.png",
    caption:
      "ライブのリアクション — 作品ページ (ログインした閲覧者の送るボタンと、届いたリアクション)",
  },
] as const;

const { shotPath } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("ライブ中 @shots", async ({ page, browser }) => {
    // 作者がエディタで開いてライブを始めている間 (#205・#691)。エディタを開いたまま、別の閲覧者が
    // 一覧・作品ページ・トップの棚を見る。
    const title = "tidal-glow-live";
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    // 雛形のままの作品は一覧に載らない (ADR 0084) ので、検索と棚に出すために書いてから保存する。
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, title, "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    // 説明はツールチップ (ブラウザが描くので写らない)。写るのは印の色と位置。
    await settle(page);
    await page.screenshot({
      path: shotPath("live-editor-top.png"),
      clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
    });

    // ログインしていない閲覧者 (cookie を持たない別の文脈)。
    const viewer = await browser.newPage({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      await viewer.goto(`/search?q=${encodeURIComponent(title)}`);
      await expect(viewer.locator(".card-live").first()).toBeVisible();
      await settle(viewer);
      await viewer.screenshot({ path: shotPath("live-card.png") });

      await viewer.goto(`/@e2e-user/${id}`);
      await expect(viewer.locator(".sketch-broadcast")).toBeVisible();
      await expect(viewer.locator("iframe")).toBeVisible();
      await settle(viewer);
      await viewer.screenshot({ path: shotPath("live-sketch-page.png") });

      // トップの棚。ヒーローとの並びが見どころなので、ページの頭から棚の終わりまでを
      // 1 枚に収める (下の特徴・新着は home.png が写している)。
      await viewer.goto("/");
      const shelf = viewer.locator("section.live-shelf");
      await expect(shelf.locator(".card-live").first()).toBeVisible();
      await expect(viewer.locator("#logo-stage")).toHaveAttribute(
        "data-state",
        /^(playing|stopped)$/
      );
      await settle(viewer);
      const box = await shelf.boundingBox();
      await viewer.screenshot({
        path: shotPath("live-shelf.png"),
        fullPage: true,
        ...(box !== null && {
          clip: { x: 0, y: 0, width: 1280, height: box.y + box.height },
        }),
      });
    } finally {
      await viewer.close();
    }
  });

  test("ライブを始められない環境 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "tidal-glow-closed", "public");
    // 段階は、ローカル専用のビルドでだけ cookie で替えられる (e2e/fixtures/release-context.ts)。
    await page.context().addCookies(
      [
        ["X-Test-Environment", "production"],
        ["X-Test-Live-Broadcasting", "beta"],
        ["X-Test-Others", "production"],
      ].map(([name = "", value = ""]) => ({ name, value, url: WEB_ORIGIN }))
    );
    await page.reload();
    await openShareMenu(page);
    await expect(page.locator("#share-live")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu-live-unavailable.png"),
      clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
    });
  });

  test("ライブの閲覧者数 @shots", async ({ page, browser }) => {
    // 作者がエディタで開いている作品を、ログインしていない閲覧者が 2 つのページで
    // 見ている (#205 第 4 段)。数は作品ページとエディタにだけ出る (一覧には出ない)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-viewers", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);

    const anonymous = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const viewers = [await anonymous.newPage(), await anonymous.newPage()];
      for (const viewer of viewers) {
        await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
        await expect(viewer.locator(".sketch-broadcast")).toBeVisible();
      }
      const shown = viewers[0];
      if (shown === undefined) throw new Error("閲覧者のページがありません");

      // 説明はツールチップ (ブラウザが描くので写らない)。写るのは数と位置。
      await expect(page.locator("#broadcast-status")).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await settle(page);
      await page.screenshot({
        path: shotPath("live-viewers-editor-top.png"),
        clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
      });

      await expect(shown.locator(".sketch-broadcast-viewers")).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await expect(shown.locator("iframe")).toBeVisible();
      await settle(shown);
      // 印は帯の右寄りの琥珀の点と人数 (ADR 0079)。帯とその少し下までを写す。
      const header = await shown.locator(".sketch-bar").boundingBox();
      await shown.screenshot({
        path: shotPath("live-viewers-sketch-page.png"),
        clip: {
          x: 0,
          y: 0,
          width: 1280,
          height: header !== null ? header.y + header.height + 16 : 240,
        },
      });
    } finally {
      await anonymous.close();
    }
  });

  test("ライブのリアクション @shots", async ({ page, browser }) => {
    // 作者が受け付けをオンにした作品に、ログインした 2 人目が作品ページから送る (#206)。
    // 表示は数秒で消えるので、届いたらすぐ撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-reactions", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    // 受け付けは共有欄の末尾。
    await page.locator("#reactions-toggle").click();
    await expect(page.locator("#reactions-toggle")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu.png"),
      clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
    });
    await page.keyboard.press("Escape");

    const sender = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const sending = await sender.newPage();
      await openEditor(sending);
      await loginAsSecondViewer(sending);
      await sending.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(sending.locator("#reaction-picker")).toBeVisible();
      await expect(sending.locator("iframe")).toBeVisible();

      // 送るボタンは手を動かした時だけ出る (#505)。
      await wakeSketchCards(sending);
      await sending.locator('.reaction-send[data-kind="clap"]').click();
      // 吹き出しは 4 秒の動きの終わりに消える。待つ処理の長さに左右されないよう、
      // 待たずに撮れる送り手の作品ページを先に撮る。
      await expect(
        sending.locator("#reaction-feed .reaction-bubble").first()
      ).toBeVisible();
      await sending.screenshot({
        path: shotPath("live-reactions-sketch-page.png"),
      });

      await expect(
        page.locator("#reaction-feed .reaction-bubble").first()
      ).toBeVisible();
      // 吹き出しは待つ対象から外す (待つと消えてから撮ることになる — #514)。
      await settle(page, { ignore: ".reaction-bubble" });
      await page.screenshot({ path: shotPath("live-reactions-editor.png") });
    } finally {
      await sender.close();
    }
  });
}

export const live: ShotArea = { shots: SHOTS, scenes };
