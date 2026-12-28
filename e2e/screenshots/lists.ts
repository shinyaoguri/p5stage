/** 画面の証跡: 作品の一覧とプロフィール (トップ・フィード・棚・いいね)。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect } from "@playwright/test";

import { hoverGridCard, openGrid } from "../shot-scenes";
import { FAKE_VIEWER } from "../fake-github/viewer";
import {
  login,
  openEditor,
  saveNewSketch,
  typeIntoEditor,
  unlistedTab,
} from "../helpers";
import { WEB_ORIGIN } from "../origins";
import {
  captureFor,
  SEED_AUTHOR,
  SEED_SKETCH,
  MOTION_VIEWPORT,
  settle,
  type ShotArea,
} from "./capture";
import { test } from "./steady";
import { setTheme } from "../theme";

const SHOTS = [
  {
    file: "home.png",
    caption:
      "トップ (1440 — 書き始めるヒーローの下に、ライブ中・新着・派生が続いている作品・ステージ・スタジオ・タグから・できることの帯を縦に並べる。スタジオは出せるものが無い間も見出しと案内を残す #900 / ADR 0155)",
  },
  {
    file: "home-narrow.png",
    caption: "トップ (390 — ヘッダーのナビは帯の下の 2 段目 ADR 0155)",
  },
  {
    file: "lineage.png",
    caption: "作品の系譜を広げて見るページ (1280) #1372",
  },
  { file: "lineage-narrow.png", caption: "作品の系譜 (390・ライト) #1372" },
  {
    file: "home-derivatives.png",
    caption:
      "トップ — 「派生が続いている作品」の棚 (1440 — 元の作品と、その新しい派生を 1 行に並べる #454)",
  },
  {
    file: "home-derivatives-light.png",
    caption: "トップ — 「派生が続いている作品」の棚 (1440・ライト)",
  },
  {
    file: "home-derivatives-narrow.png",
    caption: "トップ — 「派生が続いている作品」の棚 (390 — 派生は 2 件まで)",
  },
  {
    file: "user.png",
    caption: "ユーザーページ (1280 — 左にプロフィール・右に活動と作品)",
  },
  { file: "user-narrow.png", caption: "ユーザーページ (390 — 縦に積む)" },
  {
    file: "profile-headline.png",
    caption:
      "プロフィールの見出しの作品 (1280 — 作者が選んだ作品の動くサムネイルを名前の上に横いっぱいに置く #493)",
  },
  {
    file: "profile-headline-narrow.png",
    caption: "プロフィールの見出しの作品 (390 — 帯は 2:1)",
  },
  {
    file: "profile-headline-dialog.png",
    caption:
      "見出しの作品を選ぶ (本人にだけ出る。候補は自分の、誰でも開ける公開作品)",
  },
  {
    file: "own-unlisted.png",
    caption:
      "ユーザーページの本人の限定公開の作品 (本人にだけ出るタブと一覧 — #426)",
  },
  {
    file: "likes.png",
    caption:
      "いいねした作品 (1280 — 本人にだけ見える一覧と、アカウントメニューの入口。Gist が消えた作品は印付きで並ぶ)",
  },
  {
    file: "notices.png",
    caption:
      "お知らせ (1280 — ベルから開く小さな一覧。上から、フォロー中の人のライブ・締切が近い回・新しい回・主催に届いた作品。左の縦線が未読 #1561)",
  },
  { file: "notices-light.png", caption: "お知らせ (1280・ライト)" },
  { file: "notices-narrow.png", caption: "お知らせ (390 — 幅いっぱい)" },
  {
    file: "follow.png",
    caption: "作者のページのフォローのボタン (1280 — 押す前)",
  },
  { file: "follow-on.png", caption: "フォローした後 (1280)" },
  {
    file: "following.png",
    caption:
      "フォロー中 (1280 — 本人にだけ見える一覧と、アカウントメニューの入口)",
  },
  { file: "explore.png", caption: "フィード /explore (1440)" },
  {
    file: "explore-narrow.png",
    caption:
      "フィード /explore (390 — ヘッダーのナビは帯の下の 2 段目で、「作品」に現在地の印 ADR 0155)",
  },
  {
    file: "site-header-narrow-light.png",
    caption:
      "サイトのヘッダー (390・明 — /explore/studios。ナビ「作品」「ステージ」「スタジオ」を 2 段目に等分し、「スタジオ」に現在地の印 ADR 0155)",
  },
  {
    file: "card-hover.png",
    caption:
      "カードのホバー再生 — マウスを乗せた 1 枚だけが動く (撮ったときの見え方で縮めて、静止画と同じ範囲を見せる)",
  },
  {
    file: "card-hover-motion.webp",
    caption:
      "カードのホバー再生 (動き) — 静止画 → 乗せると実行に替わる → 外すと静止画へ戻る (種の作品は黒い四角を描くだけ。見るのは切り替えの境目。録画にマウスのカーソルは映らない)",
  },
  {
    file: "tag-chips.png",
    caption:
      "タグ別の一覧 — フィードと同じタグのチップの行。今のタグが塗られ、「すべて」でフィードへ戻る (U-4)",
  },
  {
    file: "grid.png",
    caption:
      "作品の一覧 (1440 — 大きさは初期値の小。正方形のタイルを間 2px で並べ、交点には印を置かない #1033)",
  },
  {
    file: "grid-hover.png",
    caption:
      "作品の一覧 — 乗せた作品の内側に白枠を出し、左下の題を反転する (作者のページなので作者は出さない #417)",
  },
  {
    file: "grid-large.png",
    caption: "作品の一覧 — 大きさを大にしたところ (右上の切り替え #417)",
  },
  {
    file: "grid-narrow.png",
    caption: "作品の一覧 (390 — 小で 2 列 #417)",
  },
  {
    file: "grid-light.png",
    caption:
      "作品の一覧 (ライト — 交点の十字と縁取りを外し、作品の色を保つ #1033)",
  },
  {
    file: "grid-hover-motion.webp",
    caption:
      "作品の白枠 (動き・1/5 の速さ) — 入った点から両方向に伸び、隣の作品では新しい位置から始まる #1033",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("ユーザーページ @shots", async ({ page }) => {
    // GitHub のプロフィールに倣った 2 カラムと、狭い画面での積み方を見る。
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}`);
    await expect(page.locator(".activity .timeline")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("user.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("user-narrow.png"),
      fullPage: true,
    });
  });

  test("トップ @shots", async ({ page }) => {
    // トップ (#204 / #453)。ヒーローから最後の帯まで 1 枚で見たいので、ページ全体を撮る。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    // 立体のロゴが出るまで待つ (その前は平らなロゴが見えている)。
    await expect(page.locator("#logo-stage")).toHaveAttribute(
      "data-state",
      /^(playing|stopped)$/
    );
    await settle(page);
    await page.screenshot({ path: shotPath("home.png"), fullPage: true });

    // 狭めるとロゴは見出しの下へ回る。大きさが変わるので描き直しを待つ。
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("home-narrow.png"),
      fullPage: true,
    });
  });

  test("派生の棚 @shots", async ({ page }) => {
    // 元の作品と派生の組 (#454)。全体の写しでは小さいので、棚だけを切り出す。
    const shelf = page.locator("section.derivative-shelf");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(shelf).toBeVisible();
    await shelf.scrollIntoViewIfNeeded();
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives.png") });

    await setTheme(page, "light");
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives-light.png") });

    await setTheme(page, "dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives-narrow.png") });
  });

  test("作品の系譜 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/@e2e-relay-1/E2ERelayNext1231/lineage");
    await expect(page.locator(".lineage-current")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("lineage.png") });

    await setTheme(page, "light");
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("lineage-narrow.png") });
  });

  test("フィード @shots", async ({ page }) => {
    // 広い画面で何列並ぶか、狭い画面でヘッダーがどう折り返すかを見る (#163 / #204)。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/explore");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page.screenshot({ path: shotPath("explore.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("explore-narrow.png") });

    // 狭い幅のナビの 2 段目 (ADR 0155) を、明るい面で帯だけ切り出す。
    await setTheme(page, "light");
    await page.goto("/explore/studios");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page
      .locator("header.site-header")
      .screenshot({ path: shotPath("site-header-narrow-light.png") });
  });

  test("作品の一覧の並び @shots", async ({ page }) => {
    const sizes = await openGrid(page);
    await settle(page);
    await page.screenshot({ path: shotPath("grid.png") });

    const card = await hoverGridCard(page);
    await settle(page);
    const box = (await card.boundingBox())!;
    await page.screenshot({
      path: shotPath("grid-hover.png"),
      clip: {
        x: Math.max(0, box.x - box.width),
        y: Math.max(0, box.y - 40),
        width: box.width * 3,
        height: box.height + 80,
      },
    });
    await page.mouse.move(0, 0);

    await sizes.getByRole("button", { name: "大", exact: true }).click();
    await settle(page);
    await page.screenshot({ path: shotPath("grid-large.png") });

    await sizes.getByRole("button", { name: "小", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("grid-narrow.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, "light");
    await settle(page);
    await page.screenshot({ path: shotPath("grid-light.png") });
  });

  test("カードのホバー再生 @shots", async ({ page }) => {
    // 種の作品は 800x600 の文書で撮ったことにしてある (e2e/seed.sql)。カードの枠に
    // canvas が収まって見えるか、静止画との境目が無いかを見る (U-3 / ADR 0040)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${SEED_AUTHOR}`);
    const card = page.locator(`a.card[data-play-sketch='${SEED_SKETCH}']`);
    await card.hover();
    await expect(card).toHaveAttribute("data-play", "playing");
    await settle(page);
    await page.screenshot({ path: shotPath("card-hover.png") });
  });

  test("タグのチップ @shots", async ({ page }) => {
    // フィード (19・20) にも同じ行が出る。ここではタグを選んだ側の見え方を撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tags/${encodeURIComponent("e2e-群れのタグ")}`);
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page.screenshot({ path: shotPath("tag-chips.png") });
  });

  test("プロフィールの見出しの作品 @shots", async ({ page }) => {
    // 本人の公開作品を保存して見出しに選ぶ (#493)。区切りとサムネイルを待つので長く取る。
    // 最後に外して、ほかの撮影が見る本人のプロフィールに帯を残さない。
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditor(page);
    await login(page);
    await openEditor(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(480,240); noStroke(); } function draw(){ background(20,30,60); for(let i=0;i<12;i++){ fill(255,120+i*10,80+i*12); circle(40+i*38+sin(frameCount*0.05+i)*12,120+cos(frameCount*0.04+i)*60,28); } }"
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    const title = "見出しに置いた作品";
    const id = await saveNewSketch(page, title, "public");

    const endpoint = "/api/users/me/headline";
    await expect
      .poll(
        async () => {
          const response = await page.request.put(endpoint, {
            headers: { Origin: WEB_ORIGIN },
            data: { sketchId: id },
          });
          if (!response.ok()) return 0;
          const body = (await response.json()) as { headline: unknown };
          return body.headline === null ? 0 : 1;
        },
        { message: "見出しに選べません", timeout: 60_000 }
      )
      .toBe(1);

    try {
      await page.goto(`/@${FAKE_VIEWER.login}`);
      await expect(page.locator("a.headline")).toBeVisible();
      await expect(
        page.locator("main[data-own-tabs-ready='true']")
      ).toBeAttached();
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline.png") });

      await page.getByRole("button", { name: "見出しの作品を選ぶ" }).click();
      await expect(
        page.getByRole("dialog", { name: "見出しの作品を選ぶ" })
      ).toBeVisible();
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline-dialog.png") });
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 390, height: 844 });
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline-narrow.png") });
    } finally {
      await page.request.put(endpoint, {
        headers: { Origin: WEB_ORIGIN },
        data: { sketchId: null },
      });
    }
  });

  test("本人の限定公開の作品 @shots", async ({ page }) => {
    // 本人にだけ出るタブと、本人にだけ返す一覧 (#426)。並べるものを 1 つは持たせる。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "限定公開の作品の見本", "unlisted");
    await page.goto(`/@${FAKE_VIEWER.login}`);
    const tab = await unlistedTab(page);
    await tab.click();
    await expect(
      page.getByRole("heading", { name: "限定公開の作品", exact: true })
    ).toBeVisible();
    await expect(page.locator(`a.card[href$="/${id}"]`)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("own-unlisted.png") });
  });

  test("いいねした作品 @shots", async ({ page }) => {
    // 本人にだけ見える一覧 (#201)。並ぶのは種が付けてあるいいね (e2e/seed.sql)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await page.goto("/likes");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    // 入口 (アカウントメニューの項目) も同じ 1 枚に入れる。
    await page
      .locator("header.site-header")
      .getByRole("button", { name: /アカウントのメニュー/ })
      .click();
    await settle(page);
    await page.screenshot({ path: shotPath("likes.png") });
  });

  test("お知らせとフォロー @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    // 4 種類を 1 度に並べるため、一覧の中身だけ差し替える (求め方は notices.test.ts が見る)。
    await page.route("**/notice-*.svg", (route) => {
      const seed = Number(/notice-(\d)/.exec(route.request().url())?.[1]);
      const lines = Array.from({ length: 12 }, (_, i) => {
        const size = 116 - i * 9;
        return `<rect x="${(120 - size) / 2}" y="${(120 - size) / 2}" width="${size}" height="${size}" rx="${seed === 1 ? size / 2 : 0}" fill="none" stroke-width="3" stroke="hsl(${seed * 85 + i * 9} 80% 60%)" transform="rotate(${seed * i * 3} 60 60)"/>`;
      });
      return route.fulfill({
        contentType: "image/svg+xml",
        body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#101014"/>${lines.join("")}</svg>`,
      });
    });
    const MINUTE = 60_000;
    await page.route("**/api/notices", (route) => {
      const now = Date.now();
      const notice = (
        kind: string,
        index: number,
        from: string,
        title: string,
        ago: number,
        rest: object = {}
      ) => ({
        kind,
        at: now - ago * MINUTE,
        unread: index < 2,
        href: `/@${SEED_AUTHOR}/${SEED_SKETCH}`,
        title,
        from,
        avatarUrl: null,
        imageUrl: `/notice-${index}.svg`,
        deadlineAt: null,
        fresh: 0,
        ...rest,
      });
      return route.fulfill({
        json: {
          at: now,
          notices: [
            notice("live", 0, "mika", "雨の輪郭", 3.5, {
              avatarUrl: "/notice-1.svg",
            }),
            notice("deadline", 1, "メディア演習 2026", "第 3 回 くり返し", 90, {
              deadlineAt: now + 5.5 * 60 * MINUTE,
            }),
            notice("collection", 2, "メディア演習 2026", "第 4 回 ノイズ", 200),
            notice("entries", 3, "夜の勉強会", "12 月の持ち寄り", 320, {
              fresh: 5,
            }),
          ],
        },
      });
    });
    const openNotices = async (path: Parameters<typeof shotPath>[0]) => {
      await page.evaluate(() => sessionStorage.clear());
      await page.goto("/explore");
      const bell = page.locator(".notice-bell");
      await expect(bell).toHaveAttribute("data-unread", "live");
      await bell.click();
      await expect(page.locator("#site-notices .notice")).toHaveCount(4);
      await settle(page);
      await page.screenshot({ path: shotPath(path) });
    };
    await openNotices("notices.png");
    await setTheme(page, "light");
    await openNotices("notices-light.png");
    await setTheme(page, "dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await openNotices("notices-narrow.png");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${SEED_AUTHOR}`);
    const follow = page.locator("main [data-follow]");
    await expect(follow).toBeVisible();
    // 前の実行が途中で止まっていても、押す前の姿から撮る。
    if ((await follow.innerText()) === "フォロー中") await follow.click();
    await expect(follow).toHaveText("フォロー");
    await settle(page);
    await page.screenshot({ path: shotPath("follow.png") });
    const saved = page.waitForResponse("**/api/follows/*");
    await follow.click();
    await saved;
    await page.mouse.move(0, 0);
    await settle(page);
    await page.screenshot({ path: shotPath("follow-on.png") });

    await page.goto("/following");
    await expect(page.locator("main .person")).not.toHaveCount(0);
    await page.getByRole("button", { name: /アカウントのメニュー/ }).click();
    await settle(page);
    await page.screenshot({ path: shotPath("following.png") });
    await page.keyboard.press("Escape");
    await follow.first().click();
    await expect(follow.first()).toHaveText("フォロー");
  });

  /*
   * 動きの証跡 (#297)。録画はこの場面のために作るコンテキストにだけ掛ける (他の撮影まで
   * 録画すると重い。`test.use({ video })` は describe の中に置けない)。
   *
   * 場面を足すときは: SHOTS に `.webp` の項目を足し、`recordingPage` で開いたページで
   * 動かして最後に `saveMotion` を呼ぶ。切り出しの開始は `elapsed()` で、見せたい動きの
   * 少し前に取る。
   */
  test("カードのホバー再生 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      // 録画はページを作ったときから回る。そこからの経過で、読み込みの後ろだけを切り出す。
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}`);
      const card = page.locator(`a.card[data-play-sketch='${SEED_SKETCH}']`);
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeVisible();
      await settle(page);
      const from = elapsed();
      const clip = await card.boundingBox();
      if (clip === null) throw new Error("カードが画面にありません");

      // 静止画 → 乗せて動き出す → 外して静止画へ戻る、を一続きで見せる。
      await page.waitForTimeout(1000);
      await card.hover();
      await expect(card).toHaveAttribute("data-play", "playing");
      await page.waitForTimeout(2500);
      await page.mouse.move(0, 0);
      await expect(card).not.toHaveAttribute("data-play");
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "card-hover-motion.webp",
        from,
        clip,
      });
    } finally {
      await context.close();
    }
  });

  test("作品の白枠 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto("/@e2e-crowd");
      const cards = page.locator("a.card");
      await expect(cards.nth(2)).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 200ms の白枠がどの点から伸びるかを見られるようにする。
      const cdp = await context.newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.2 });
      const first = (await cards.nth(0).boundingBox())!;
      const third = (await cards.nth(2).boundingBox())!;
      await page.mouse.move(first.x - 4, first.y + first.height / 4);
      for (const [index, fraction] of [0.25, 0.8, 0.4].entries()) {
        const box = (await cards.nth(index).boundingBox())!;
        const y = box.y + box.height * fraction;
        await page.mouse.move(box.x - 1, y);
        await page.mouse.move(box.x + 10, y);
        await page.waitForTimeout(1300);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);

      await saveMotion(page, testInfo, {
        file: "grid-hover-motion.webp",
        from,
        clip: {
          x: first.x,
          y: first.y,
          width: third.x + third.width - first.x,
          height: first.height,
        },
      });
    } finally {
      await context.close();
    }
  });
}

export const lists: ShotArea = { shots: SHOTS, scenes };
