/**
 * スタジオのページの「いま書いています」(#534 / ADR 0090)。
 *
 * 確かめる約束:
 *
 * - 所属者がスタジオに出した公開の作品をエディタで開いている間 (ライブ中 — ADR 0037)、
 *   スタジオのページに「いま書いています」の欄が出て、その作品のカードにライブの印が付く
 * - 誰も書いていなければ欄ごと出さない。エディタを閉じれば、次に開いたときに欄が消える
 *
 * スタジオと関わりの無い作品を並べないこと・所属していない閲覧者に出さないことは、
 * 単体テスト (`studios-live.test.ts`) が固定している。雛形のまま (listing_hold) の作品を
 * 並べないのは、トップの棚と同じ条件 (`LIVE_SKETCH_CONDITION`) を使うことで揃えている。
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor, saveNewSketch, typeIntoEditor } from "./helpers";
import {
  addCollection,
  addOwn,
  createStudioAsHost,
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

    // メンバーがエディタで開くとライブ中になる。
    const editor = await context.newPage();
    await editor.goto(`/edit?sketch=${sketchId}`);
    await expect(editor.locator("#editor-root")).toHaveAttribute(
      "data-broadcast",
      "connected"
    );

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
    // メンバーにも出る。
    await member.reload();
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
