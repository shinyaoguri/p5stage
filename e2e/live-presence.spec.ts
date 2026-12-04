/**
 * 配信中 — 作者がエディタで開いている間 (#205 / ADR 0037)。
 *
 * 「配信中」は作者が同期チャネルに繋いでいる間で、Durable Object がその始まりと
 * 終わりを D1 (`sketches.live_since`) に書く。判断そのものは単体テストが固定している
 * (`live-presence.test.ts`)。ここでしか確かめられないのは、**エディタ → Worker
 * (所有者の確認) → Durable Object → D1** という往復が実際につながることと、
 * 本物の WebSocket が閉じた・黙ったときに印が倒れること。
 *
 * 観測は作品の API (`GET /api/sketches/:id` の `sketch.liveSince`) で行う。
 * 一覧・カードの印・エディタの表示は次の段で、この段では画面に出さない
 * (エディタは状態を `#editor-root[data-broadcast]` に出すだけ)。
 *
 * 生存確認の間隔は `LIVE_PRESENCE_PING_SECONDS` で縮めてある (playwright.config.ts)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  openWorkMenu,
  saveNewSketch,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 種として置いてある、**ログインする人とは別人**の公開作品 (e2e/seed.sql)。 */
const FOREIGN_PUBLIC_ID = "E2EPublicSketch0";

/**
 * 作者が生存確認を送る間隔 (秒)。playwright.config.ts の
 * `LIVE_PRESENCE_PING_SECONDS` と組。
 */
const PING_SECONDS = 2;

/**
 * 黙った接続が失効するまでの最長 (ミリ秒)。
 *
 * 失効のしきい値 (生存確認 3 回ぶん) を過ぎた後、Durable Object が見に起きる
 * (2 回ぶんごと) までかかる (`lib/live/presence.ts` の `presenceTiming`)。
 */
const EXPIRY_MAX_MS = PING_SECONDS * 1000 * (3 + 2);

/** 起床の揺れ・D1 への往復のぶん。 */
const EXPIRY_SLACK_MS = 5_000;

/** 配信が終わるのを待つ上限。閉じた知らせが届けばすぐ倒れるが、失効の道まで待つ。 */
const END_TIMEOUT_MS = EXPIRY_MAX_MS + EXPIRY_SLACK_MS;

/** 作品の配信中の印。配信していなければ null。 */
async function liveSince(page: Page, id: string): Promise<number | null> {
  const response = await page.request.get(`${WEB_ORIGIN}/api/sketches/${id}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    sketch?: { liveSince?: number | null };
  };
  expect(body.sketch).toBeDefined();
  return body.sketch?.liveSince ?? null;
}

/** エディタの作者接続の状態 (`author-presence.ts` の `AuthorPresenceState`)。 */
function broadcastState(page: Page) {
  return page.locator("#editor-root");
}

/**
 * エディタを通さずに、作者の口へ素の WebSocket を張る。**生存確認を送らない。**
 *
 * 張った後の様子 (開いたか・閉じた code) はページに残し、`rawSocketState` で読む。
 * 呼ぶページは本体のオリジンに居ること (作者の口は出どころを確かめる)。
 */
async function openRawAuthorSocket(page: Page, id: string): Promise<void> {
  await page.evaluate(
    (url) => {
      const state: { opened: boolean; code: number | null } = {
        opened: false,
        code: null,
      };
      (globalThis as { __authorProbe?: typeof state }).__authorProbe = state;
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => {
        state.opened = true;
      });
      socket.addEventListener("close", (event) => {
        state.code = event.code;
      });
    },
    `${WEB_ORIGIN.replace(/^http/, "ws")}/api/sketches/${id}/live/author`
  );
}

function rawSocketState(
  page: Page
): Promise<{ opened: boolean; code: number | null }> {
  return page.evaluate(() => {
    const state = (
      globalThis as {
        __authorProbe?: { opened: boolean; code: number | null };
      }
    ).__authorProbe;
    if (state === undefined) throw new Error("素の接続を張っていません");
    return { ...state };
  });
}

/** 作品メニューから公開範囲を切り替える (確認には同意する)。 */
async function toggleVisibility(page: Page, toastText: string): Promise<void> {
  page.once("dialog", (dialog) => void dialog.accept());
  await openWorkMenu(page);
  await page.locator("#visibility").click();
  await expect(
    toasts(page, "success").filter({ hasText: toastText })
  ).toBeVisible();
}

/** ログインして、公開の作品を 1 つ保存したエディタ。作品 ID を返す。 */
async function savePublicSketch(page: Page, title: string): Promise<string> {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
  );
  return saveNewSketch(page, title, "public");
}

test.describe("配信中 (作者の接続)", () => {
  test("作者が公開作品をエディタで開くと配信中になり、閉じると戻る", async ({
    page,
    context,
  }, testInfo) => {
    // 閉じた知らせが届かなかった場合は失効の道で倒れる。その待ちのぶんを足す。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-配信中になる");
    await expect(broadcastState(page)).toHaveAttribute(
      "data-broadcast",
      "connected"
    );
    await expect.poll(() => liveSince(page, id)).not.toBeNull();

    // 閉じた後に API を引くページ。cookie は要らないが、同じ文脈で足りる。
    const probe = await context.newPage();
    await page.close();
    await expect
      .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
      .toBeNull();
  });

  test("同じ作者が 2 つのタブで開いていると、最後の 1 本を閉じるまで配信は続く", async ({
    page,
    context,
  }, testInfo) => {
    // 1 本目を閉じた後、失効しうる長さを待ち切ってから「まだ続いている」を見る。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS * 2);

    const id = await savePublicSketch(page, "e2e-2 つのタブで配信");
    await expect.poll(() => liveSince(page, id)).not.toBeNull();
    const since = await liveSince(page, id);

    const second = await context.newPage();
    await second.goto(`/edit?sketch=${id}`);
    await expect(broadcastState(second)).toHaveAttribute(
      "data-broadcast",
      "connected"
    );

    await page.close();
    // 残ったタブは生存確認を送り続けているので、失効の待ちを過ぎても終わらない。
    // 時刻も動かない (配信は途切れていない)。
    await second.waitForTimeout(END_TIMEOUT_MS);
    expect(await liveSince(second, id)).toBe(since);

    const probe = await context.newPage();
    await second.close();
    await expect
      .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
      .toBeNull();
  });

  test("生存確認が途絶えた作者の接続は失効し、配信が終わる", async ({
    page,
    context,
  }, testInfo) => {
    // 回線が切れた・端末が眠ったときの道。閉じた知らせはサーバに届かないので、
    // 失効を待つこと自体が中身。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS * 2);

    const id = await savePublicSketch(page, "e2e-黙った作者");
    const probe = await context.newPage();
    await probe.goto("/");
    // エディタの接続 (生存確認を送り続ける) を先に外す。
    await page.close();
    await expect
      .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
      .toBeNull();

    // 作者として繋ぐが、生存確認を送らない = こちらからは繋がったままに見える接続。
    await openRawAuthorSocket(probe, id);
    await expect.poll(() => liveSince(probe, id)).not.toBeNull();
    expect((await rawSocketState(probe)).opened).toBe(true);

    await expect
      .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
      .toBeNull();
    // 失効させた接続は、理由 (`LIVE_STALE_CODE`) を付けて閉じられている。
    await expect
      .poll(async () => (await rawSocketState(probe)).code)
      .toBe(4003);
  });

  test("ログインしていない人と他人は、作者として繋げない", async ({
    page,
    browser,
  }) => {
    // cookie を持たない人。
    const anonymous = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const anonymousPage = await anonymous.newPage();
      await anonymousPage.goto("/");
      await openRawAuthorSocket(anonymousPage, FOREIGN_PUBLIC_ID);
      // 断りは upgrade の前 (401)。ブラウザには開かずに閉じたことだけが見える。
      await expect
        .poll(async () => (await rawSocketState(anonymousPage)).code)
        .not.toBeNull();
      expect((await rawSocketState(anonymousPage)).opened).toBe(false);
    } finally {
      await anonymous.close();
    }

    // ログインしているが、種の作品の持ち主ではない (404 — 存在も漏らさない)。
    await openEditor(page);
    await login(page);
    await openRawAuthorSocket(page, FOREIGN_PUBLIC_ID);
    await expect
      .poll(async () => (await rawSocketState(page)).code)
      .not.toBeNull();
    expect((await rawSocketState(page)).opened).toBe(false);

    // 持ち主はログインしないので、この作品はどの spec からも配信中にならない。
    expect(await liveSince(page, FOREIGN_PUBLIC_ID)).toBeNull();
  });

  test("限定公開の作品は配信中にならず、公開へ変えると始まり、戻すと終わる", async ({
    page,
    context,
  }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(60); noLoop(); }"
    );
    const id = await saveNewSketch(
      page,
      "e2e-限定公開は配信しない",
      "unlisted"
    );

    // エディタは限定公開の作品には繋ぎにいかない。
    await expect(broadcastState(page)).toHaveAttribute("data-broadcast", "off");
    expect(await liveSince(page, id)).toBeNull();

    // 自分の作品でも、限定公開なら作者の口は繋いだ直後に理由を付けて閉じる
    // (`LIVE_ENDED_CODE`)。一覧に出さないものには印も立てない (ADR 0011)。
    const probe = await context.newPage();
    await probe.goto("/");
    await openRawAuthorSocket(probe, id);
    await expect
      .poll(async () => (await rawSocketState(probe)).code)
      .toBe(4002);
    expect(await liveSince(probe, id)).toBeNull();

    // 公開にすると、そのまま配信が始まる。
    await toggleVisibility(page, "公開にしました");
    await expect(broadcastState(page)).toHaveAttribute(
      "data-broadcast",
      "connected"
    );
    await expect.poll(() => liveSince(page, id)).not.toBeNull();

    // 限定公開へ戻すと、変える同じ書き込みで印が倒れる (Durable Object の起床を待たない)。
    await toggleVisibility(page, "限定公開にしました");
    expect(await liveSince(page, id)).toBeNull();
    await expect(broadcastState(page)).toHaveAttribute("data-broadcast", "off");
  });
});
