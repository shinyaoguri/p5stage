/**
 * ライブ中 — 作者がエディタで開いている間 (#205 / ADR 0037)。
 *
 * 「ライブ」は作者が同期チャネルに繋いでいる間で、Durable Object がその始まりと
 * 終わりを D1 (`sketches.live_since`) に書く。判断そのものは単体テストが固定している
 * (`live-presence.test.ts`)。ここでしか確かめられないのは、**エディタ → Worker
 * (所有者の確認) → Durable Object → D1** という経路が実際につながることと、
 * 本物の WebSocket が閉じた・黙ったときにライブの印が消えること。
 *
 * 観測は作品の API (`GET /api/sketches/:id` の `sketch.liveSince`) で行う。
 *
 * 第 2 段で画面の印が加わった (下の「ライブの印」)。エディタの操作列の印・一覧の
 * カードの印・作品ページの印。第 3 段でトップの「いま作っています」の棚が加わった。
 * **手元の wrangler dev には共有キャッシュが無い**ので、本番なら最大 60 秒遅れる
 * 一覧の印やトップの棚も、ここでは読み直せばすぐ変わる。E2E が待つのは
 * 閉じた知らせが届くまで (届かなければ失効まで) で、キャッシュの遅れは待たない。
 *
 * 生存確認の間隔は `LIVE_PRESENCE_PING_SECONDS` で縮めてある (playwright.config.ts)。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  answerConfirm,
  gistLink,
  typeIntoEditor,
  login,
  toasts,
  openEditor,
  openSketchInfo,
  closeSketchInfo,
  saveNewSketch,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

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

/** 起床の揺れ・D1 へのラウンドトリップのぶん。 */
const EXPIRY_SLACK_MS = 5_000;

/** ライブが終わるのを待つ上限。閉じた知らせが届けばすぐ倒れるが、失効の道まで待つ。 */
const END_TIMEOUT_MS = EXPIRY_MAX_MS + EXPIRY_SLACK_MS;

/**
 * 閲覧者が去ったときの数が「即時に」届いたとみなす上限 (ミリ秒)。
 *
 * 作者がいる間は Durable Object が生存確認 2 回ぶん (ここでは 4 秒) ごとに起きて、
 * その突き合わせでも今の数を配り直す。既定の待ち時間で待つと、去ったときの知らせが
 * 壊れていても突き合わせが追い付いて緑になる。**起床の周期の半分**で待ち、去った
 * ときの知らせそのものを見る。
 */
const VIEWER_LEFT_TIMEOUT_MS = (PING_SECONDS * 1000 * 2) / 2;

/** 作品のライブの印。ライブでなければ null。 */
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
 * エディタを通さずに、作者用のエンドポイントへ素の WebSocket を張る。**生存確認を送らない。**
 *
 * 張った後の様子 (開いたか・閉じた code) はページに残し、`rawSocketState` で読む。
 * 呼ぶページは本体のオリジンに居ること (作者用のエンドポイントは出どころを確かめる)。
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

/** 「作品について」の公開範囲の行から切り替える (確認には同意する — ADR 0099 決定 6)。 */
async function toggleVisibility(page: Page, toastText: string): Promise<void> {
  await openSketchInfo(page);
  await page.locator("#sketch-visibility-change").click();
  await answerConfirm(page, /^(公開|限定公開)にする$/);
  await expect(
    toasts(page, "success").filter({ hasText: toastText })
  ).toBeVisible();
  await closeSketchInfo(page);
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

test.describe("ライブ中 (作者の接続)", () => {
  test("作者が公開作品をエディタで開くとライブ中になり、閉じると戻る", async ({
    page,
    context,
  }, testInfo) => {
    // 閉じた知らせが届かなかった場合は失効の道で倒れる。その待ちのぶんを足す。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-ライブ中になる");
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

  test("同じ作者が 2 つのタブで開いていると、最後の 1 本を閉じるまでライブは続く", async ({
    page,
    context,
  }, testInfo) => {
    // 1 本目を閉じた後、失効しうる長さを待ち切ってから「まだ続いている」を見る。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS * 2);

    const id = await savePublicSketch(page, "e2e-2 つのタブでライブ");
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
    // 時刻も動かない (ライブは途切れていない)。
    await second.waitForTimeout(END_TIMEOUT_MS);
    expect(await liveSince(second, id)).toBe(since);

    const probe = await context.newPage();
    await second.close();
    await expect
      .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
      .toBeNull();
  });

  test("生存確認が途絶えた作者の接続は失効し、ライブが終わる", async ({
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

    // 持ち主はログインしないので、この作品はどの spec からもライブ中にならない。
    expect(await liveSince(page, FOREIGN_PUBLIC_ID)).toBeNull();
  });

  test("限定公開の作品はライブ中にならず、公開へ変えると始まり、戻すと終わる", async ({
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
      "e2e-限定公開はライブにならない",
      "unlisted"
    );

    // エディタは限定公開の作品には繋ぎにいかない。
    await expect(broadcastState(page)).toHaveAttribute("data-broadcast", "off");
    expect(await liveSince(page, id)).toBeNull();
    // タブのアイコンも通常のまま (#556)。
    await expect(tabIcon(page)).toHaveAttribute("href", "/favicon.svg");

    // 自分の作品でも、限定公開なら作者用のエンドポイントは繋いだ直後に理由を付けて
    // 閉じる (`LIVE_ENDED_CODE`)。一覧に出さないものには印も立てない (ADR 0011)。
    const probe = await context.newPage();
    await probe.goto("/");
    await openRawAuthorSocket(probe, id);
    await expect
      .poll(async () => (await rawSocketState(probe)).code)
      .toBe(4002);
    expect(await liveSince(probe, id)).toBeNull();

    // 公開にすると、そのままライブが始まる。
    await toggleVisibility(page, "公開にしました");
    await expect(broadcastState(page)).toHaveAttribute(
      "data-broadcast",
      "connected"
    );
    await expect.poll(() => liveSince(page, id)).not.toBeNull();
    // ライブ中はタブのアイコンがライブの色の判子になる (#556)。
    await expect(tabIcon(page)).toHaveAttribute("href", "/favicon-live.svg");

    // 限定公開へ戻すと、変える同じ書き込みで印が消える (Durable Object の起床を待たない)。
    await toggleVisibility(page, "限定公開にしました");
    expect(await liveSince(page, id)).toBeNull();
    await expect(broadcastState(page)).toHaveAttribute("data-broadcast", "off");
    await expect(tabIcon(page)).toHaveAttribute("href", "/favicon.svg");
  });
});

/** タブのアイコン (`BaseLayout.astro` の `<link rel="icon">`、ライブ中の差し替えは `live-favicon.ts`)。 */
function tabIcon(page: Page) {
  return page.locator('link[rel="icon"]');
}

/** エディタの操作列の「ライブ」の印 (`broadcast-indicator.ts`)。 */
function editorBroadcastMark(page: Page) {
  return page.locator("#broadcast-status");
}

/** 一覧のカード (検索の結果) にある、その作品の「ライブ」の印。 */
function cardLiveMark(page: Page, id: string) {
  return page.locator(`a.card[href="/@${FAKE_VIEWER.login}/${id}"] .card-live`);
}

/** 作品ページの「ライブ」の印。出ているかは `data-broadcasting` と CSS が決める。 */
function pageLiveMark(page: Page) {
  // 帯の中の琥珀の印 (#466)。
  return page.locator(".sketch-bar .sketch-broadcast");
}

/**
 * 作品ページの「ライブ」の印の中にある、今見ている数 (第 4 段)。数は
 * `data-viewers` に、見せる数字は `.sketch-broadcast-viewers-count` に出る。
 */
function pageViewerCount(page: Page) {
  return page.locator(".sketch-broadcast-viewers");
}

/** エディタの操作列の印に添える、今見ている数 (第 4 段)。 */
function editorViewerCount(page: Page) {
  return editorBroadcastMark(page).locator(".broadcast-viewers");
}

/** トップの「いま作っています」の棚 (第 3 段)。ライブ中が 0 件なら無い。 */
function liveShelf(page: Page) {
  return page.locator("section.live-shelf");
}

/** トップの棚にある、その作品のカード。 */
function shelfCard(page: Page, id: string) {
  return liveShelf(page).locator(`a.card[href="/@${FAKE_VIEWER.login}/${id}"]`);
}

/** 作品を検索で引く (名前は spec ごとに違うので、並列の保存に押し出されない)。 */
async function openSearch(page: Page, title: string): Promise<void> {
  await page.goto(`/search?q=${encodeURIComponent(title)}`);
}

/** ログインしていない閲覧者。 */
async function anonymousContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ baseURL: WEB_ORIGIN });
}

/** 作者が GitHub 側で Gist を消した状況を作る (ADR 0026 — flow.spec.ts と同じ)。 */
async function deleteGistOnGitHub(
  request: APIRequestContext,
  gistId: string
): Promise<void> {
  const response = await request.delete(
    `${FAKE_GITHUB_ORIGIN}/gists/${gistId}`,
    { headers: { Authorization: "Basic e2e" } }
  );
  expect(response.status()).toBe(204);
}

test.describe("ライブの印 (エディタ・一覧のカード・作品ページ)", () => {
  test("作者が公開作品を開いている間だけ、エディタ・カード・作品ページに出る", async ({
    page,
    context,
    browser,
  }, testInfo) => {
    // 閉じた知らせが届かなかった場合は失効の道で倒れる。その待ちを 2 回ぶん足す
    // (閉じる → 開き直す → もう一度閉じる)。
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS * 2);

    const title = "e2e-ライブの印を見る";
    const id = await savePublicSketch(page, title);

    // エディタ: 繋がっている間はライブ中として出る。
    await expect(editorBroadcastMark(page)).toBeVisible();
    await expect(editorBroadcastMark(page)).toHaveClass(/is-live/);
    await expect(editorBroadcastMark(page)).toHaveAttribute(
      "aria-label",
      /^ライブ/
    );
    // 並びは 保存状態 │ ライブ │ 表示モード (#314)。印は保存の右・表示モードの左。
    const save = await page.locator("#save").boundingBox();
    const mark = await editorBroadcastMark(page).boundingBox();
    const viewMode = await page.locator("#view-mode-controls").boundingBox();
    if (save === null || mark === null || viewMode === null)
      throw new Error("保存・ライブの印・表示モードのどれかが描かれていません");
    expect(mark.x).toBeGreaterThan(save.x + save.width);
    expect(viewMode.x).toBeGreaterThan(mark.x + mark.width);
    await expect.poll(() => liveSince(page, id)).not.toBeNull();

    const anonymous = await anonymousContext(browser);
    try {
      // 一覧のカード。
      const list = await anonymous.newPage();
      await openSearch(list, title);
      await expect(cardLiveMark(list, id)).toBeVisible();

      // 作品ページ。開いたままにして、作者の出入りを読み直さずに追う (チャネルの知らせ)。
      const viewer = await anonymous.newPage();
      await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(viewer.locator(".sketch-page")).toHaveAttribute(
        "data-live-state",
        "live"
      );
      await expect(pageLiveMark(viewer)).toBeVisible();

      // 作者がエディタを閉じる → 開いたままの作品ページから印が消える。
      await page.close();
      await expect(pageLiveMark(viewer)).toBeHidden({
        timeout: END_TIMEOUT_MS,
      });
      // 一覧は読み直すと消えている (本番は共有キャッシュのぶん最大 60 秒遅れる)。
      await expect
        .poll(
          async () => {
            await openSearch(list, title);
            return cardLiveMark(list, id).count();
          },
          { timeout: END_TIMEOUT_MS }
        )
        .toBe(0);

      // 作者がもう一度開く → 開いたままの作品ページに印が戻る。
      const editor = await context.newPage();
      await editor.goto(`/edit?sketch=${id}`);
      await expect(editorBroadcastMark(editor)).toHaveClass(/is-live/);
      await expect(pageLiveMark(viewer)).toBeVisible();

      const probe = await context.newPage();
      await editor.close();
      await expect
        .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
        .toBeNull();
      await expect(pageLiveMark(viewer)).toBeHidden();
    } finally {
      await anonymous.close();
    }
  });

  test("限定公開の作品では、エディタにも作品ページにも出ない", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(90); noLoop(); }"
    );
    const id = await saveNewSketch(page, "e2e-限定公開に印は無い", "unlisted");

    await expect(broadcastState(page)).toHaveAttribute("data-broadcast", "off");
    await expect(editorBroadcastMark(page)).toBeHidden();

    const anonymous = await anonymousContext(browser);
    try {
      const viewer = await anonymous.newPage();
      await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
      // 限定公開の札は帯の題の横 (#466)。
      await expect(
        viewer.locator(".sketch-bar .sketch-unlisted")
      ).toBeVisible();
      // 印の器そのものを置かない (チャネルの知らせが来ても出しようが無い)。
      await expect(pageLiveMark(viewer)).toHaveCount(0);
      // 閲覧者数の器も印の中にあるので無い (限定公開の閲覧者数はどこにも出ない)。
      await expect(pageViewerCount(viewer)).toHaveCount(0);
      await expect(viewer.locator(".sketch-page")).not.toHaveAttribute(
        "data-broadcasting"
      );
    } finally {
      await anonymous.close();
    }

    // 公開にすると印が出る (操作列の印は作品の状態を追う)。
    await toggleVisibility(page, "公開にしました");
    await expect(editorBroadcastMark(page)).toHaveClass(/is-live/);
    // 限定公開へ戻すと消える。
    await toggleVisibility(page, "限定公開にしました");
    await expect(editorBroadcastMark(page)).toBeHidden();
  });

  test("凍結した作品をエディタで開いても、作者として繋ぎにいかない", async ({
    page,
    context,
    request,
  }) => {
    // 開くときは保存済み → 凍結の順に状態が出る。間で繋ぐ作品を決めると、凍結した
    // 作品に一瞬だけ繋ぎうる (今は開く応答が `gist: null` なので繋がないが、順序の
    // 側でも守る — edit.astro の `presenceReady`)。作者用のエンドポイントへ張った接続を
    // ページの側で数える。
    const id = await savePublicSketch(
      page,
      "e2e-凍結した作品はライブにならない"
    );
    const gistId = ((await gistLink(page).getAttribute("href")) ?? "")
      .split("/")
      .pop();
    expect(gistId).toBeTruthy();
    await page.close();
    await deleteGistOnGitHub(request, gistId ?? "");

    const editor = await context.newPage();
    await editor.addInitScript(() => {
      const opened: string[] = [];
      (globalThis as { __authorSockets?: string[] }).__authorSockets = opened;
      const Native = globalThis.WebSocket;
      globalThis.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (String(url).includes("/live/author")) opened.push(String(url));
        }
      };
    });

    // 開いた時点で凍結と分かる作品 (作品を開く応答が Gist の消失を返す)。保存の
    // 導線は最初から閉じているので、保存して気付かせる段は要らない。
    await editor.goto(`/edit?sketch=${id}`);
    await expect(editor.locator("#frozen-banner")).toBeVisible();
    await expect(editor.locator("#save")).toHaveAttribute(
      "data-save-status",
      "frozen"
    );
    await expect(broadcastState(editor)).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    await expect(editorBroadcastMark(editor)).toBeHidden();
    expect(
      await editor.evaluate(
        () =>
          (globalThis as { __authorSockets?: string[] }).__authorSockets ?? null
      )
    ).toEqual([]);
  });
});

/**
 * ライブ中の作品の閲覧者数 (第 4 段)。数は作品ページとエディタにだけ、チャネルの
 * 知らせで即時に出る (一覧のカード・トップの棚には出さない — ADR 0037 の追記)。
 * Durable Object は閲覧者の出入りのたびに数を配るので、待つのは知らせが届くまでで、
 * 失効や alarm は待たない。
 */
test.describe("ライブの閲覧者数", () => {
  test("閲覧者が作品ページを開くと作者のエディタと閲覧者のページの数が増え、閉じると減る", async ({
    page,
    browser,
  }) => {
    const title = "e2e-閲覧者数を見る";
    const id = await savePublicSketch(page, title);
    await expect(editorBroadcastMark(page)).toHaveClass(/is-live/);
    // まだ誰も見ていない。エディタは 0 を出さない (印だけ)。
    await expect(editorViewerCount(page)).toBeHidden();
    await expect(editorBroadcastMark(page)).not.toHaveAttribute("data-viewers");

    // ログインしていない閲覧者 (作者とは別の文脈)。数えるのはタブ (接続) ごと。
    const anonymous = await anonymousContext(browser);
    try {
      const first = await anonymous.newPage();
      await first.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(pageLiveMark(first)).toBeVisible();
      // 作品ページの数は見ている本人を含む。作者の側と同じ数になる。
      await expect(pageViewerCount(first)).toHaveAttribute("data-viewers", "1");
      await expect(pageViewerCount(first)).toBeVisible();
      await expect(first.locator(".sketch-broadcast-viewers-count")).toHaveText(
        "1"
      );
      await expect(pageViewerCount(first)).toHaveAttribute(
        "aria-label",
        /いま 1 人が見ています/
      );
      await expect(editorBroadcastMark(page)).toHaveAttribute(
        "data-viewers",
        "1"
      );
      await expect(editorViewerCount(page)).toHaveText("1");

      // 2 人目が開く → 開いたままの 1 人目のページと、作者のエディタの数が増える。
      const second = await anonymous.newPage();
      await second.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(pageViewerCount(second)).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await expect(pageViewerCount(first)).toHaveAttribute("data-viewers", "2");
      await expect(editorBroadcastMark(page)).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await expect(editorViewerCount(page)).toHaveText("2");
      await expect(editorBroadcastMark(page)).toHaveAttribute(
        "aria-label",
        /いま 2 人が見ています/
      );

      // 2 人目が作品ページを離れる → 減る。去ったときの知らせで即時に届く
      // (突き合わせの起床を待たない — VIEWER_LEFT_TIMEOUT_MS)。
      await second.goto("about:blank");
      await expect(pageViewerCount(first)).toHaveAttribute(
        "data-viewers",
        "1",
        {
          timeout: VIEWER_LEFT_TIMEOUT_MS,
        }
      );
      await expect(editorBroadcastMark(page)).toHaveAttribute(
        "data-viewers",
        "1",
        { timeout: VIEWER_LEFT_TIMEOUT_MS }
      );

      // 一覧のカードには数を出さない (印だけ)。
      await openSearch(second, title);
      await expect(cardLiveMark(second, id)).toBeVisible();
      await expect(
        second.locator(`a.card[href="/@${FAKE_VIEWER.login}/${id}"]`)
      ).not.toContainText("見ています");

      // 1 人目も閉じる → 作者のエディタは 0 になり、数を出さない。
      await first.close();
      await expect(editorBroadcastMark(page)).not.toHaveAttribute(
        "data-viewers",
        { timeout: VIEWER_LEFT_TIMEOUT_MS }
      );
      await expect(editorViewerCount(page)).toBeHidden();
      // ライブは続いている (閲覧者が去ってもライブの印はそのまま)。
      await expect(editorBroadcastMark(page)).toHaveClass(/is-live/);
    } finally {
      await anonymous.close();
    }
  });

  test("作者がエディタを閉じると、開いたままの作品ページから数も消える", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-ライブが終わると数も消える");
    const anonymous = await anonymousContext(browser);
    try {
      const viewer = await anonymous.newPage();
      await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(pageViewerCount(viewer)).toHaveAttribute(
        "data-viewers",
        "1"
      );

      await page.close();
      await expect(pageLiveMark(viewer)).toBeHidden({
        timeout: END_TIMEOUT_MS,
      });
      // ライブ中でない知らせには数が載らない。器も空に戻る。
      await expect(pageViewerCount(viewer)).not.toHaveAttribute("data-viewers");
      await expect(pageViewerCount(viewer)).toBeHidden();
    } finally {
      await anonymous.close();
    }
  });
});

/** トップの「いま作っています」の棚 (第 3 段)。 */
test.describe("トップの「いま作っています」の棚", () => {
  test("作者が公開作品を開いている間だけ出て、閉じると読み直したトップから消える", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-トップの棚に出る");
    await expect.poll(() => liveSince(page, id)).not.toBeNull();

    const anonymous = await anonymousContext(browser);
    try {
      const home = await anonymous.newPage();
      // 棚はライブが始まったのが新しい順に 8 件。並列の spec が後からライブを始めても、
      // 印が立った直後に読み直せば押し出されない。
      await expect
        .poll(async () => {
          await home.goto("/");
          return shelfCard(home, id).count();
        })
        .toBe(1);
      await expect(liveShelf(home).locator("#live-heading")).toHaveText(
        "いま作っています"
      );
      // 棚のカードにもライブの印が付く。
      await expect(shelfCard(home, id).locator(".card-live")).toBeVisible();
      // 棚はヒーローのすぐ下 (新着より前)。棚は本文の囲みの中にあるので、兄弟要素では
      // なく、ページの節を文書の順に並べて「ヒーローの次の節」であることを見る。
      expect(
        await home.evaluate(() => {
          const sections = [...document.querySelectorAll("main section")];
          const shelf = document.querySelector("section.live-shelf");
          const hero = document.querySelector("section.hero");
          return sections[0] === hero && sections[1] === shelf;
        })
      ).toBe(true);
      // 続きはフィードのライブの並びへ (U-4)。新着のフィードへは送らない。
      await expect(
        liveShelf(home).getByRole("link", {
          name: "ライブ中の作品をすべて見る",
        })
      ).toHaveAttribute("href", "/explore?sort=live");
      await expect(liveShelf(home).locator('a[href="/explore"]')).toHaveCount(
        0
      );

      // 作者がエディタを閉じる → 読み直したトップから消える (本番は共有キャッシュの
      // ぶん最大 60 秒遅れる。手元の wrangler dev には共有キャッシュが無い)。
      await page.close();
      await expect
        .poll(
          async () => {
            await home.goto("/");
            return shelfCard(home, id).count();
          },
          { timeout: END_TIMEOUT_MS }
        )
        .toBe(0);
    } finally {
      await anonymous.close();
    }
  });

  test("作者が閉じると、開いたままのトップからもライブの印が外れる (#428)", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-開いたまま印が外れる");
    await expect.poll(() => liveSince(page, id)).not.toBeNull();
    // 閉じた後もライブの状態を引けるように、作者のコンテキストに別のページを残す。
    const probe = await page.context().newPage();

    const anonymous = await anonymousContext(browser);
    try {
      const home = await anonymous.newPage();
      // 一覧のスクリプトは 1 分ごとに引くので、時計を進めて待たずに確かめる。
      await home.clock.install();
      await expect
        .poll(async () => {
          await home.goto("/");
          return shelfCard(home, id).locator(".card-live").count();
        })
        .toBe(1);

      // 作者がエディタを閉じ、ライブが終わるまで待つ。トップは読み直さない。
      await page.close();
      await expect
        .poll(() => liveSince(probe, id), { timeout: END_TIMEOUT_MS })
        .toBeNull();

      // 引き直す間隔を過ぎると、印だけが外れる (カードは抜かない)。
      await home.clock.runFor(60_000);
      await expect(shelfCard(home, id).locator(".card-live")).toHaveCount(0);
      await expect(shelfCard(home, id)).toHaveCount(1);
    } finally {
      await anonymous.close();
    }
  });

  test("トップの棚は空の姿では出ない (見出しがあれば必ずカードがある)", async ({
    page,
  }) => {
    // 「ライブ中が 0 件なら棚も見出しも出さない」は単体テスト
    // (`live-sketches.test.ts` の `loadLiveShelf`) が固定している。E2E は並列に走る
    // 他の spec がライブ中の作品を作るので、0 件の状態を作れない。ここで見るのは、
    // どちらの状態に当たっても成り立つこと — 棚が出ていれば中身があり、見出しだけが
    // 残った空の棚は無い。
    await page.goto("/");
    const shelves = liveShelf(page);
    const headings = page.locator("#live-heading");
    if ((await shelves.count()) === 0) {
      await expect(headings).toHaveCount(0);
      await expect(page.getByText("いま作っています")).toHaveCount(0);
    } else {
      await expect(headings).toHaveCount(1);
      expect(await shelves.locator("a.card").count()).toBeGreaterThan(0);
    }
  });
});

test.describe("フィードのライブの並び (/explore?sort=live — UI 刷新 U-4)", () => {
  test("作者が公開作品を開いている間だけ並び、並ぶのはライブ中の作品だけ", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(testInfo.timeout + END_TIMEOUT_MS);

    const id = await savePublicSketch(page, "e2e-ライブの並びに出る");
    await expect.poll(() => liveSince(page, id)).not.toBeNull();

    const anonymous = await anonymousContext(browser);
    try {
      const feed = await anonymous.newPage();
      const card = feed.locator(`a.card[href="/@${FAKE_VIEWER.login}/${id}"]`);
      await expect
        .poll(async () => {
          await feed.goto("/explore?sort=live");
          return card.count();
        })
        .toBe(1);

      await expect(feed.getByRole("heading", { level: 1 })).toHaveText(
        "ライブ中の作品"
      );
      await expect(
        feed.getByRole("navigation", { name: "並び" }).getByRole("link", {
          name: "ライブ",
        })
      ).toHaveAttribute("aria-current", "page");
      // 並ぶカードはどれもライブの印を持つ。ライブでない公開作品 (種) は並ばない。
      const cards = feed.locator("a.card");
      expect(await feed.locator("a.card .card-live").count()).toBe(
        await cards.count()
      );
      await expect(
        feed.locator(`a.card[href="/@e2e-author/${FOREIGN_PUBLIC_ID}"]`)
      ).toHaveCount(0);
      // ページ送りは持たない。
      await expect(feed.locator("[data-infinite-next]")).toHaveCount(0);

      // 作者がエディタを閉じる → 読み直した並びから消える (本番は共有キャッシュの
      // ぶん最大 60 秒遅れる)。
      await page.close();
      await expect
        .poll(
          async () => {
            await feed.goto("/explore?sort=live");
            return card.count();
          },
          { timeout: END_TIMEOUT_MS }
        )
        .toBe(0);
    } finally {
      await anonymous.close();
    }
  });
});
