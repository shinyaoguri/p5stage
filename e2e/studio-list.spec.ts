/**
 * 公開のスタジオとスタジオの一覧 (#455 / ADR 0116)。
 *
 * 確かめる約束:
 *
 * - 主催が見える範囲を「公開」にすると、一覧・トップの棚・検索に載ることを確かめてから広げる
 * - 公開のスタジオは `/explore/studios` に載り、カードに受付中の回とその締切が出る。
 *   一覧は誰に対しても同じなので共有キャッシュに載せる
 * - サイトの検索 (`/search`) で、題の語からスタジオが見つかる
 * - 公開でも「誰でも参加」を選べ、所属していない人がページから参加できる
 * - 「URL を知る人」に戻すと一覧からも検索からも消える (確かめは出ない — 狭める操作)
 */

import { expect, test } from "@playwright/test";

import { login, openEditor } from "./helpers";
import {
  addCollection,
  createStudioAsHost,
  memberContext,
  openSettings,
  setAccess,
} from "./studio-helpers";

const LIST_PATH = "/explore/studios";

/** `datetime-local` の値 (ブラウザの時刻帯で読まれる)。一覧で前に来るよう近い締切にする。 */
function soon(days: number): string {
  const at = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

test.describe("スタジオの一覧", () => {
  test("公開にすると一覧と検索に載り、URL を知る人に戻すと消える", async ({
    page,
    browser,
  }) => {
    test.slow();
    const stamp = String(Date.now());
    const title = `E2E 公開スタジオ ${stamp}`;
    const id = await createStudioAsHost(page, { title });
    await addCollection(page, { title: "冬の回", deadline: soon(1) });

    // 設定には 3 つ目の範囲「公開」がある。公開でも「誰でも参加」を選べる。
    await openSettings(page, id);
    const panel = page.locator("#studio-access");
    const open = panel.locator("input[name='joinPolicy'][value='open']");
    await panel.locator("input[name='visibility'][value='public']").check();
    await expect(open).toBeEnabled();
    await page.reload();

    // 所属者だけから一度に広げる確かめは、外に開くことと一覧に載ることの両方を言う。
    const message = await setAccess(page, "public", "open");
    expect(message).toContain("スタジオの一覧・トップの棚・サイトの検索に載り");
    expect(message).toContain("外からは見えないまま");
    await expect(page.locator("#studio-visibility")).toHaveText(
      "公開 (スタジオの一覧に載ります)"
    );

    const outsiderCtx = await browser.newContext();
    const memberCtx = await memberContext(browser);
    try {
      // 未ログインの人の一覧に、受付中の回と締切つきで載る。
      const outsider = await outsiderCtx.newPage();
      const response = await outsider.goto(LIST_PATH);
      expect(response?.status()).toBe(200);
      expect(response?.headers()["cache-control"]).toBe(
        "public, max-age=0, s-maxage=60"
      );
      const card = outsider.locator(`#studio-list [data-studio-id='${id}']`);
      await expect(card).toContainText(title);
      await expect(card.locator("[data-open-round]")).toContainText("受付中");
      await expect(card.locator("[data-open-round]")).toContainText("冬の回");
      await expect(card.locator("[data-open-round] time")).toHaveCount(1);
      await card.click();
      await expect(outsider).toHaveURL(`/studios/${id}`);
      await expect(outsider.locator("#studio-title")).toHaveText(title);

      // Markdown は公開中でも未ログインの表示だけ。主催向けの情報は配らない。
      const markdown = { headers: { Accept: "text/markdown" } };
      const guest = await outsider.request.get(`/studios/${id}`, markdown);
      expect(guest.headers()["content-type"]).toContain("text/markdown");
      expect(guest.headers()["cache-control"]).toContain("private");
      expect(await guest.text()).toContain(`# ${title}`);
      const host = await page.request.get(`/studios/${id}`, markdown);
      expect(host.headers()["content-type"]).toContain("text/html");

      // 検索の語から見つかる。
      await outsider.goto(`/search?q=${stamp}`);
      await expect(
        outsider.locator(`#search-studios [data-studio-id='${id}']`)
      ).toContainText(title);

      // 所属していない人がページの「参加する」から参加できる (公開 × 誰でも)。
      const member = await memberCtx.newPage();
      await openEditor(member);
      await login(member);
      await member.goto(`/studios/${id}`);
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );

      // URL を知る人に戻すのは狭める操作なので確かめは出ず、一覧からも検索からも消える。
      expect(await setAccess(page, "unlisted", "open")).toBeNull();
      await outsider.goto(LIST_PATH);
      await expect(outsider.locator(`[data-studio-id='${id}']`)).toHaveCount(0);
      await outsider.goto(`/search?q=${stamp}`);
      await expect(outsider.locator(`[data-studio-id='${id}']`)).toHaveCount(0);
      // ページそのものは URL を知る人に見えたまま。
      const unlisted = await outsider.request.get(`/studios/${id}`, markdown);
      expect(unlisted.status()).toBe(200);
      expect(unlisted.headers()["content-type"]).toContain("text/html");
    } finally {
      await outsiderCtx.close();
      await memberCtx.close();
    }
  });

  test("URL を知る人から公開へは、一覧に載ることだけを確かめる", async ({
    page,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 一覧に載せる ${Date.now()}`,
    });
    await setAccess(page, "unlisted", "invite");

    const message = await setAccess(page, "public", "invite");
    expect(message).toContain("一覧に載せますか");
    expect(message).toContain("外から見える作品は変わりません");

    // 受付中の回が無くても一覧には載る (カードに回の行は出ない)。
    await page.goto(LIST_PATH);
    const card = page.locator(`#studio-list [data-studio-id='${id}']`);
    await expect(card).toBeVisible();
    await expect(card.locator("[data-open-round]")).toHaveCount(0);
  });
});
