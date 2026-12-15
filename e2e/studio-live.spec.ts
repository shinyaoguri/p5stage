/**
 * スタジオのページの「いま書いています」(#534 / ADR 0090)。
 *
 * 確かめる約束:
 *
 * - 所属者がスタジオに出した公開の作品をエディタで開いてライブを始めている間 (ライブ中 —
 *   ADR 0037・#691 / ADR 0108)、
 *   スタジオのページに「いま書いています」の欄が出て、その作品のカードにライブの印が付く
 * - 誰も書いていなければ欄ごと出さない。エディタを閉じれば、次に開いたときに欄が消える
 *
 * - 限定公開の作品でも、スタジオに出していればライブを始められ、所属者にだけ見える (#858 /
 *   ADR 0131)。所属者には編集中の版も届き、URL を知るだけの人には届かない。公開の一覧には出ない。
 *   公開へ変えると選択ごと取り消し、外へのライブには化けない
 * - 所属者にだけ見せるライブの印は、スタジオのページを開いたままでも 1 分後に外れない (#921)。
 *   開いたままの一覧から終わったライブの印を外す仕組み (#428) は公開のライブしか知らない
 * - 「作業中を見せ合う」コレクション (#859 / ADR 0131 決定 7〜11) に出した作品は、ライブを始めなくても
 *   作者がエディタで開いている間は所属者に見える (公開作品でも公開のライブにはならない)。作者は
 *   「この回はスタジオに見せない」で止められる。参加の画面とコレクションの見出しで知らせる
 *
 * スタジオと関わりの無い作品を並べないこと・所属していない閲覧者に出さないことは、
 * 単体テスト (`studios-live.test.ts`) が固定している。雛形のまま (listing_hold) の作品を
 * 並べないのは、トップの棚と同じ条件 (`LIVE_SKETCH_CONDITION`) を使うことで揃えている。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import {
  openEditor,
  openShareMenu,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  startLive,
  switchVisibility,
  typeIntoEditor,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import {
  addCollection,
  addOwn,
  createStudioAsHost,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

/** ライブが終わるのを待つ上限。閉じた知らせは普通すぐ届く (失効の道でも 30 秒に収まる)。 */
const END_TIMEOUT_MS = 30_000;

/** スタジオのページの「いま書いています」の欄にある、ある作品のカード。 */
function liveCard(page: Page, sketchId: string) {
  return page.locator(`[data-studio-live] a.card[href$="/${sketchId}"]`);
}

test("所属者がスタジオに出した作品を書いている間、スタジオのページに「いま書いています」が出る", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E いま書いています ${Date.now()}`,
  });
  await addCollection(page, { title: "お題" });
  const invite = await inviteUrl(page);

  // 誰も書いていなければ欄ごと出さない。
  await expect(page.locator("[data-studio-live]")).toHaveCount(0);

  const context = await memberContext(browser);
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    // 雛形のままの作品は一覧に載らない (listing_hold — ADR 0084) ので、トップの棚と同じく
    // ここにも並ばない。書いてから保存する。
    const title = "ライブで書くお題";
    await openEditor(member);
    await typeIntoEditor(
      member,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const sketchId = await saveNewSketch(member, title, "public");
    await member.goto(`/studios/${id}`);
    await addOwn(member, "お題", { id: sketchId, title });

    // メンバーがエディタで開いてライブを始めるとライブ中になる (開いただけでは始まらない)。
    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await startLive(editor);

    // 主催のスタジオのページに欄が出て、カードにライブの印が付く。
    await expect
      .poll(async () => {
        await page.reload();
        return liveCard(page, sketchId).count();
      })
      .toBe(1);
    await expect(page.locator("#studio-live-heading")).toHaveText(
      "いま書いています"
    );
    await expect(liveCard(page, sketchId).locator(".card-live")).toBeVisible();
    // メンバーにも出る (出した後はコレクションのページにいるので、スタジオのページへ戻る)。
    await gotoStudio(member);
    await expect(liveCard(member, sketchId)).toHaveCount(1);

    // エディタを閉じると、次に開いたときには欄が消える。
    await editor.close();
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.locator("[data-studio-live]").count();
        },
        { timeout: END_TIMEOUT_MS }
      )
      .toBe(0);
  } finally {
    await context.close();
  }
});

/** 今の版の API が返す版 (見る人のセッションで引く)。 */
async function headOf(
  request: APIRequestContext,
  id: string
): Promise<string | null> {
  const response = await request.get(`${WEB_ORIGIN}/api/sketches/${id}/head`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { revision: string | null }).revision;
}

/** 公開のライブの旗 (`liveSince`)。限定公開の作品にスタジオのライブで立ってはいけない。 */
async function publicLiveSince(
  request: APIRequestContext,
  id: string
): Promise<number | null> {
  const response = await request.get(`${WEB_ORIGIN}/api/sketches/${id}`);
  const body = (await response.json()) as {
    sketch?: { liveSince?: number | null };
  };
  return body.sketch?.liveSince ?? null;
}

test("限定公開の作品をスタジオに出していれば、所属者にだけライブで見せられる (#858)", async ({
  page,
  browser,
  playwright,
}) => {
  test.slow();
  const anonymous = await playwright.request.newContext();
  const id = await createStudioAsHost(page, {
    title: `E2E スタジオのライブ ${Date.now()}`,
  });
  await addCollection(page, { title: "お題" });
  const invite = await inviteUrl(page);

  const context = await memberContext(browser);
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    const title = "限定公開で書くお題";
    await openEditor(member);
    await typeIntoEditor(
      member,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const sketchId = await saveNewSketch(member, title, "unlisted");
    // 作品ページへ移ると最初の編集の回が区切られ、作品の顔が付く。
    await member.goto(`/studios/${id}`);
    await addOwn(member, "お題", { id: sketchId, title });

    // スタジオに出した限定公開の作品は、ライブを始められる。
    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await startLive(editor);
    await expect(editor.locator("#share-live-status")).toContainText(
      "スタジオの所属者にだけ見えています"
    );

    // 主催のスタジオのページに、ライブの印付きで並ぶ。
    await expect
      .poll(async () => {
        await page.reload();
        return liveCard(page, sketchId).count();
      })
      .toBe(1);
    await expect(liveCard(page, sketchId).locator(".card-live")).toBeVisible();
    // 公開のライブの旗は立たない (公開の一覧・棚には出ない)。
    expect(await publicLiveSince(anonymous, sketchId)).toBeNull();

    // ライブ中に保存した版は、区切りを待たずに所属者 (主催) には届く。
    const face = await headOf(anonymous, sketchId);
    await replaceEditorContent(
      editor,
      "function setup(){ createCanvas(80,80); background(200); noLoop(); }"
    );
    await saveAgain(editor);
    const latest = await headOf(editor.request, sketchId);
    expect(latest).not.toBe(face);
    expect(await headOf(page.request, sketchId)).toBe(latest);
    const shown = await page.request.get(
      `${WEB_ORIGIN}/api/sketches/${sketchId}/revisions/${latest ?? ""}`
    );
    expect(shown.status()).toBe(200);
    expect(shown.headers()["cache-control"]).toBe("private, no-store");

    // URL を知るだけの人には、編集中の版は届かない。
    expect(await headOf(anonymous, sketchId)).toBe(face);
    const hidden = await anonymous.get(
      `${WEB_ORIGIN}/api/sketches/${sketchId}/revisions/${latest ?? ""}`
    );
    expect(hidden.status()).toBe(404);

    // 公開へ変えると選択ごと取り消し、外へのライブには化けない。
    await switchVisibility(editor, "public");
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    await expect
      .poll(async () => {
        await page.reload();
        return page.locator("[data-studio-live]").count();
      })
      .toBe(0);
    expect(await publicLiveSince(anonymous, sketchId)).toBeNull();
  } finally {
    await context.close();
    await anonymous.dispose();
  }
});

test("所属者にだけ見せるライブの印は、スタジオのページを開いたままでも外れない (#921)", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E 開いたままのスタジオのライブ ${Date.now()}`,
  });
  await addCollection(page, { title: "お題" });
  const invite = await inviteUrl(page);

  const context = await memberContext(browser);
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    const title = "開いたままで書くお題";
    await openEditor(member);
    await typeIntoEditor(
      member,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const sketchId = await saveNewSketch(member, title, "unlisted");
    await member.goto(`/studios/${id}`);
    await addOwn(member, "お題", { id: sketchId, title });

    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await startLive(editor);

    // 一覧のスクリプトは 1 分ごとにライブ中の作品 ID を引くので、時計を進めて待たずに確かめる。
    await page.clock.install();
    await expect
      .poll(async () => {
        await page.reload();
        return liveCard(page, sketchId).locator(".card-live").count();
      })
      .toBe(1);
    // 棚には所属者にだけ見せるライブしか無い (公開のライブの一覧には載らない)。
    await expect(page.locator("[data-studio-live] a.card")).toHaveCount(1);

    // 引き直す間隔を過ぎても、まだ書いている作品の印は残る。引いたなら、その応答を
    // 受け取るまで待ってから確かめる (引かないなら待ちの上限で抜ける)。
    const answered = page
      .waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/sketches/live",
        { timeout: 5_000 }
      )
      .catch(() => null);
    await page.clock.runFor(60_000);
    await (await answered)?.finished();
    await expect(liveCard(page, sketchId).locator(".card-live")).toHaveText(
      "ライブ"
    );
    // 琥珀の枠も印と一緒に残る (枠は印の有無で引く — SketchGrid.astro)。
    await expect(liveCard(page, sketchId).locator(".thumb-box")).toHaveCSS(
      "outline-style",
      "solid"
    );
  } finally {
    await context.close();
  }
});

test("作業中を見せ合うコレクションに出した作品は、開いている間は所属者に見え、その回だけ止められる (#859)", async ({
  page,
  browser,
  playwright,
}) => {
  test.slow();
  const anonymous = await playwright.request.newContext();
  const id = await createStudioAsHost(page, {
    title: `E2E 作業中を見せ合う ${Date.now()}`,
  });
  await addCollection(page, { title: "見せ合うお題", shareWork: true });
  // コレクションの見出しで知らせる。
  await expect(page.locator("[data-share-work-line]")).toBeVisible();
  const invite = await inviteUrl(page);

  const context = await memberContext(browser);
  try {
    const member = await context.newPage();
    // 参加の画面で知らせる (参加する前に読める)。
    await member.goto(invite);
    await expect(member.locator("[data-share-work-notice]")).toBeVisible();
    await joinAsMember(member, id, invite);

    const title = "見せ合いで書くお題";
    await openEditor(member);
    await typeIntoEditor(
      member,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    // 公開作品でも、見せ合いで立つのはスタジオ向けの旗だけ。
    const sketchId = await saveNewSketch(member, title, "public");
    await member.goto(`/studios/${id}`);
    await addOwn(member, "見せ合うお題", { id: sketchId, title });

    // ライブを始めなくても、エディタで開いているだけで所属者に見える。帯の印が知らせる。
    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "connected"
    );
    await expect(
      editor.locator("#broadcast-status[data-studio-share]")
    ).toHaveAttribute("aria-label", /このスタジオの所属者に見えています/);

    await expect
      .poll(async () => {
        await page.reload();
        return liveCard(page, sketchId).count();
      })
      .toBe(1);
    await expect(liveCard(page, sketchId).locator(".card-live")).toBeVisible();
    // 公開のライブの旗は立たない (一覧に「ライブ」として載らない)。
    expect(await publicLiveSince(anonymous, sketchId)).toBeNull();

    // 保存した版は、区切りを待たずに所属者 (主催) には届き、ほかの人には届かない。
    const face = await headOf(anonymous, sketchId);
    await replaceEditorContent(
      editor,
      "function setup(){ createCanvas(80,80); background(200); noLoop(); }"
    );
    await saveAgain(editor);
    const latest = await headOf(editor.request, sketchId);
    expect(latest).not.toBe(face);
    expect(await headOf(page.request, sketchId)).toBe(latest);
    expect(await headOf(anonymous, sketchId)).toBe(face);

    // 「この回はスタジオに見せない」で止まる。主催にも編集中の版は届かなくなる。
    await openShareMenu(editor);
    const stop = editor.locator("#share-studio-share");
    await expect(stop).toContainText("この回はスタジオに見せない");
    await stop.click();
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    await expect
      .poll(async () => {
        await page.reload();
        return page.locator("[data-studio-live]").count();
      })
      .toBe(0);
    expect(await headOf(page.request, sketchId)).toBe(face);

    // 止めたことはタブに覚え、再読み込みしても見せない側のまま始まる。
    await editor.reload();
    await openShareMenu(editor);
    await expect(editor.locator("#share-studio-share")).toContainText(
      "この回もスタジオに見せる"
    );
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "off"
    );
    await page.reload();
    await expect(page.locator("[data-studio-live]")).toHaveCount(0);
  } finally {
    await context.close();
    await anonymous.dispose();
  }
});
