/**
 * ライブのリアクション (#206 / ADR 0039)。
 *
 * 閲覧者 → Durable Object → 作者のエディタと全閲覧者、と流れる。判断そのもの (種類・
 * 送り主・頻度・受け付けの書き込み) は単体テストが固定している (`live-reactions.test.ts`)。
 * ここでしか確かめられないのは、**作品ページ → Worker (セッションの確認) → DO → エディタ・
 * 別の閲覧者**の経路が実際につながることと、受け付けの切り替えが D1 と DO を通って
 * 開いたままのページのボタンを出し入れすること。
 *
 * 作者は `FAKE_VIEWER`、送る人は `FAKE_SECOND_VIEWER` (別人でないと作者本人として
 * 送れない)、もう 1 人はログインしていない閲覧者。
 *
 * 届いた数は `#reaction-feed` の `data-received` で数える。1 つの表示は 4 秒で消えるので、
 * 表示の数ではなく届いた数を見る。
 */

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  loginAsSecondViewer,
  openEditor,
  saveNewSketch,
  startLive,
  typeIntoEditor,
  wakeSketchCards,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 「数秒以内に出る」の上限。 */
const ARRIVAL_TIMEOUT_MS = 5_000;

/**
 * 切り替えが開いたままのページに届くまでの上限。**突き合わせの周期より短くする。**
 *
 * 作者がいる間、DO は生存確認 2 回ぶん (`LIVE_PRESENCE_PING_SECONDS` = 2 秒 —
 * playwright.config.ts — の 2 倍で 4 秒) ごとに起きて受け付けの知らせを配り直す。
 * 上限がそれより長いと、切り替えの API が DO に知らせる即時の経路
 * (`refreshReactions`) が壊れていても、周期の配り直しが補って緑のまま通る。
 */
const TOGGLE_TIMEOUT_MS = (2 * 1000 * 2) / 2;

/**
 * 「届かない」を確かめるために待つ長さ。届くなら数百ミリ秒で着くので、その数倍を待つ。
 * 作者がいる間は DO が生存確認 2 回ぶん (ここでは 4 秒) ごとに起きて受け付けの知らせを
 * 配り直すが、リアクションは配り直さない。
 */
const SILENCE_MS = 2_500;

/** 種として置いてある、**ログインする人とは別人**の公開作品 (e2e/seed.sql)。 */
const FOREIGN_PUBLIC_ID = "E2EPublicSketch0";

/**
 * ログインして、公開の作品を 1 つ保存し、ライブを始めたエディタ。作品 ID を返す。
 *
 * リアクションはライブ中にだけ届き、受け付けのスイッチもライブ中にだけ出る。ライブは
 * 保存しただけでは始まらない (#691 / ADR 0108)。
 */
async function savePublicSketch(page: Page, title: string): Promise<string> {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(80,80); background(120); noLoop(); }"
  );
  const id = await saveNewSketch(page, title, "public");
  await startLive(page);
  return id;
}

/** エディタの受け付けのスイッチ (帯の「見せる」のメニューの末尾 — ADR 0099 決定 3)。 */
function toggle(page: Page) {
  return page.locator("#reactions-toggle");
}

/** 「見せる」のメニューを開く (開いていれば何もしない)。 */
async function openShowMenu(page: Page): Promise<void> {
  const opener = page.locator("#show-toggle");
  if ((await opener.getAttribute("aria-expanded")) !== "true") {
    await opener.click();
  }
  await expect(page.locator("#show-menu")).toBeVisible();
}

/** スイッチを押して、着地 (`aria-pressed`) を待つ。 */
async function setAccepting(page: Page, accepting: boolean): Promise<void> {
  await openShowMenu(page);
  await expect(toggle(page)).toBeVisible();
  await expect(toggle(page)).toBeEnabled();
  if ((await toggle(page).getAttribute("aria-pressed")) !== String(accepting)) {
    await toggle(page).click();
  }
  await expect(toggle(page)).toHaveAttribute("aria-pressed", String(accepting));
}

/** 届いたリアクションの器 (エディタ・作品ページで同じ)。 */
function feed(page: Page) {
  return page.locator("#reaction-feed");
}

/** 届いたリアクションの数。まだ 1 つも届いていなければ 0。 */
async function received(page: Page): Promise<number> {
  return Number((await feed(page).getAttribute("data-received")) ?? "0");
}

/** 作品ページの送るボタンの列。 */
function picker(page: Page) {
  return page.locator("#reaction-picker");
}

/** 作品ページを開き、同期チャネルに繋がってライブ中と分かるまで待つ。 */
async function openSketchPage(page: Page, id: string): Promise<void> {
  await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
  await expect(page.locator(".sketch-page")).toHaveAttribute(
    "data-live-state",
    "live"
  );
  await expect(page.locator(".sketch-page")).toHaveAttribute(
    "data-broadcasting",
    "1"
  );
}

/** 2 人目 (送る人) としてログインした文脈。 */
async function senderContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  const page = await context.newPage();
  await openEditor(page);
  await loginAsSecondViewer(page);
  await page.close();
  return context;
}

/**
 * 画面を通さずに、閲覧者の口へ素の WebSocket を張り、開いたらリアクションを `count` 回
 * 続けて送る。閉じた code はページに残し、`rawCloseCode` で読む。
 */
async function sendRaw(page: Page, id: string, count: number): Promise<void> {
  await page.evaluate(
    ({ url, count }) => {
      const state: { opened: boolean; code: number | null } = {
        opened: false,
        code: null,
      };
      (globalThis as { __reactionProbe?: typeof state }).__reactionProbe =
        state;
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => {
        state.opened = true;
        for (let i = 0; i < count; i += 1) {
          socket.send(JSON.stringify({ type: "react", kind: "fire" }));
        }
      });
      socket.addEventListener("close", (event) => {
        state.code = event.code;
      });
    },
    {
      url: `${WEB_ORIGIN.replace(/^http/, "ws")}/api/sketches/${id}/live`,
      count,
    }
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (globalThis as { __reactionProbe?: { opened: boolean } })
            .__reactionProbe?.opened ?? false
      )
    )
    .toBe(true);
}

function rawCloseCode(page: Page): Promise<number | null> {
  return page.evaluate(
    () =>
      (globalThis as { __reactionProbe?: { code: number | null } })
        .__reactionProbe?.code ?? null
  );
}

test.describe("ライブのリアクション", () => {
  test("受け付け中に送ると、作者のエディタと別の閲覧者に数秒以内に送り主付きで出る", async ({
    page,
    browser,
    context,
  }) => {
    const id = await savePublicSketch(page, "e2e-リアクションを送る");
    await setAccepting(page, true);

    const sender = await senderContext(browser);
    const anonymous = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const sending = await sender.newPage();
      await openSketchPage(sending, id);
      const watching = await anonymous.newPage();
      await openSketchPage(watching, id);

      // ログインしていない閲覧者には送るボタンが出ない (見るのはできる)。
      await expect(picker(sending)).toBeVisible();
      await expect(picker(watching)).toBeHidden();

      // 作者本人が自分の作品ページを開いても送るボタンは出ない。
      const own = await context.newPage();
      await openSketchPage(own, id);
      await expect(picker(own)).toBeHidden();

      // 送るボタンは手を動かした時だけ出る (#505)。
      await wakeSketchCards(sending);
      await sending.locator('.reaction-send[data-kind="clap"]').click();
      // 送った直後は間隔のあいだ押せない (サーバも同じ間隔で絞る)。
      await expect(
        sending.locator('.reaction-send[data-kind="clap"]')
      ).toBeDisabled();

      for (const target of [page, watching, sending]) {
        await expect(feed(target)).toHaveAttribute("data-received", "1", {
          timeout: ARRIVAL_TIMEOUT_MS,
        });
      }
      // 送り主の名前は Worker がセッションから確かめた値 (2 人目の login)。
      const bubble = feed(page).locator(".reaction-bubble").first();
      await expect(bubble).toHaveAttribute("data-kind", "clap");
      await expect(bubble).toHaveAttribute(
        "data-from",
        FAKE_SECOND_VIEWER.login
      );
      await expect(bubble).toContainText(`@${FAKE_SECOND_VIEWER.login}`);
      await expect(bubble).toHaveAttribute(
        "aria-label",
        new RegExp(`@${FAKE_SECOND_VIEWER.login} から`)
      );
      await expect(
        feed(watching).locator(
          `.reaction-bubble[data-from="${FAKE_SECOND_VIEWER.login}"]`
        )
      ).toHaveCount(1);

      // 表示は数秒で消える (端に残り続けない)。
      await expect(feed(page).locator(".reaction-bubble")).toHaveCount(0, {
        timeout: 10_000,
      });
    } finally {
      await sender.close();
      await anonymous.close();
    }
  });

  test("作品ページの札が消えている間も、届いたリアクションは出す (#505)", async ({
    page,
    browser,
  }) => {
    const id = await savePublicSketch(page, "e2e-札が消えていても届く");
    await setAccepting(page, true);

    const sender = await senderContext(browser);
    const anonymous = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const watching = await anonymous.newPage();
      await openSketchPage(watching, id);
      // 手を動かさないので、版と反応の札は消える。
      await expect(watching.locator(".sketch-page")).toHaveAttribute(
        "data-cards",
        "hidden",
        { timeout: 8_000 }
      );

      // 画面を通さずに送る (送り手のページの札の出し入れに左右されないように)。
      const sending = await sender.newPage();
      await openSketchPage(sending, id);
      await sendRaw(sending, id, 1);

      await expect(feed(watching)).toHaveAttribute("data-received", "1", {
        timeout: ARRIVAL_TIMEOUT_MS,
      });
      await expect(
        feed(watching).locator(".reaction-bubble").first()
      ).toBeVisible();
      // 届いたことで札まで出すことはしない (見ている人の手は動いていない)。
      await expect(watching.locator(".sketch-page")).toHaveAttribute(
        "data-cards",
        "hidden"
      );
    } finally {
      await sender.close();
      await anonymous.close();
    }
  });

  test("受け付けていない間は送る UI が出ず、送っても届かない。切り替えるたびに出し入れする", async ({
    page,
    browser,
  }) => {
    const id = await savePublicSketch(page, "e2e-リアクションを受け付けない");
    // 既定はオフ。
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");

    const sender = await senderContext(browser);
    try {
      const sending = await sender.newPage();
      await openSketchPage(sending, id);
      await expect(picker(sending)).toBeHidden();

      // 画面を通さずに送っても、DO が捨てる。
      await sendRaw(sending, id, 1);
      await sending.waitForTimeout(SILENCE_MS);
      expect(await received(page)).toBe(0);
      expect(await received(sending)).toBe(0);

      // 作者がオンにすると、開いたままのページにボタンが出る (読み直さない)。
      await setAccepting(page, true);
      await expect(picker(sending)).toBeVisible({
        timeout: TOGGLE_TIMEOUT_MS,
      });
      // オフに戻すと引っ込む。
      await setAccepting(page, false);
      await expect(picker(sending)).toBeHidden({
        timeout: TOGGLE_TIMEOUT_MS,
      });

      // 作者がエディタを閉じる (ライブが終わる) と、受け付けていても出ない。
      await setAccepting(page, true);
      await expect(picker(sending)).toBeVisible({
        timeout: TOGGLE_TIMEOUT_MS,
      });
      await page.close();
      await expect(picker(sending)).toBeHidden({ timeout: 15_000 });
    } finally {
      await sender.close();
    }
  });

  test("1 つの接続から連打しても、頻度を超えた分は届かず、続けると切られる", async ({
    page,
    browser,
  }) => {
    const id = await savePublicSketch(page, "e2e-リアクションを連打する");
    await setAccepting(page, true);

    const sender = await senderContext(browser);
    try {
      const sending = await sender.newPage();
      await openSketchPage(sending, id);

      // 開いた瞬間に 5 回続けて送る。通るのは最初の 1 回 (1 秒に 1 回)。
      await sendRaw(sending, id, 5);
      await expect(feed(page)).toHaveAttribute("data-received", "1", {
        timeout: ARRIVAL_TIMEOUT_MS,
      });
      await page.waitForTimeout(SILENCE_MS);
      expect(await received(page)).toBe(1);
      expect(await received(sending)).toBe(1);
      // 捨てられた 4 回は違反の上限 (10 回) に満たないので、接続は切られない。
      expect(await rawCloseCode(sending)).toBeNull();

      // 捨てられる分を送り続けると、理由 (`LIVE_REACTION_ABUSE_CODE`) を付けて切られる。
      await sendRaw(sending, id, 20);
      await expect.poll(() => rawCloseCode(sending)).toBe(4004);
      // 2 度目の連打で通るのは、前に通ってから 1 秒以上経った最初の 1 回だけ。
      await page.waitForTimeout(SILENCE_MS);
      expect(await received(page)).toBe(2);
    } finally {
      await sender.close();
    }
  });

  test("受け付けの設定は作品ごとに残り、開き直してもそのまま。持ち主しか変えられない", async ({
    page,
    context,
  }) => {
    const id = await savePublicSketch(page, "e2e-リアクションの設定を残す");
    await setAccepting(page, true);

    // 作品を返す API にも出る。
    const sketch = async (): Promise<{ liveReactions?: unknown }> => {
      // ページを閉じた後にも引くので、コンテキストの `request` を使う。
      const response = await context.request.get(
        `${WEB_ORIGIN}/api/sketches/${id}`
      );
      expect(response.ok()).toBe(true);
      return (
        (await response.json()) as { sketch: { liveReactions?: unknown } }
      ).sketch;
    };
    expect((await sketch()).liveReactions).toBe(true);

    // エディタを開き直してもオンのまま。新しいタブはライブを選んでいないので始め直す
    // (スイッチはライブ中にだけ出る)。
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(`/edit?sketch=${id}`);
    await startLive(reopened);
    await expect(toggle(reopened)).toHaveAttribute("aria-pressed", "true");

    // オフにして開き直すとオフのまま。同じタブの再読み込みはライブの選択を覚えている。
    await setAccepting(reopened, false);
    await reopened.reload();
    await expect(reopened.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "connected"
    );
    await expect(toggle(reopened)).toHaveAttribute("aria-pressed", "false");
    expect((await sketch()).liveReactions).toBe(false);

    // 他人の作品は変えられない (存在も漏らさない 404)。
    const status = await reopened.evaluate(async (foreign) => {
      const response = await fetch(`/api/sketches/${foreign}/live/reactions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      return {
        status: response.status,
        cacheControl: response.headers.get("Cache-Control"),
      };
    }, FOREIGN_PUBLIC_ID);
    expect(status).toEqual({ status: 404, cacheControl: "no-store" });
  });
});
