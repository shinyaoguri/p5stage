/**
 * スタジオの見える範囲と参加の仕方 (#283 / ADR 0043 の決定 6・7)。
 *
 * 確かめる約束:
 *
 * - 見える範囲を「URL を知る人」(unlisted) に広げると、未ログインの人にもページが見える。
 *   応答は `private, no-store` のまま、検索にも載せない
 * - **members の間に出された限定公開の作品は、広げた後も外から見えない**。公開作品は見える。
 *   作者が出し直すと、そのときの範囲で記録し直され、外から見えるようになる
 * - 広げる操作では、これまでの限定公開の作品は外から見えないままだと主催に示す。
 *   外に開いたスタジオでは、作品を出す欄で外から見えることを知らせる
 * - 外の人には主催の名前とメンバーの人数だけを見せ、メンバーの名前は出さない
 * - 誰でも参加できる (open) スタジオでは、未ログインの人がログインを挟んで
 *   ページの「参加する」から参加できる。open は unlisted のときだけ選べる
 * - members のスタジオには、鍵なしでは参加できない (ページも 404 のまま)
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import {
  answerConfirm,
  completeLogin,
  confirmDialog,
  login,
  openEditor,
} from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  formsReady,
  inviteUrl,
  joinAsMember,
  memberContext,
  chooseSketch,
  openEntryPanel,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";

/**
 * 主催が設定 (#397) で見える範囲と参加の仕方を変える。広げる操作なら確認に答え、
 * その文言を返す。保存した後はスタジオページへ戻る。
 */
async function setAccess(
  page: Page,
  visibility: "members" | "unlisted",
  joinPolicy: "invite" | "open"
): Promise<string | null> {
  const studioUrl = /^\/studios\/[^/]+/.exec(new URL(page.url()).pathname)?.[0];
  if (studioUrl === undefined) throw new Error("スタジオのページにいません");
  await page.goto(`${studioUrl}/settings`);
  await formsReady(page);
  const panel = page.locator("#studio-access");
  await panel
    .locator(`input[name='visibility'][value='${visibility}']`)
    .check();
  await panel
    .locator(`input[name='joinPolicy'][value='${joinPolicy}']`)
    .check();

  await panel.getByRole("button", { name: "保存" }).click();
  // 広げるときだけ確かめの問いが出る。出たら答える。
  const settled = page.locator(
    `#studio-access-form[data-current-visibility='${visibility}']`
  );
  await expect(confirmDialog(page).or(settled).first()).toBeVisible();
  let confirmed: string | null = null;
  if (await confirmDialog(page).isVisible()) {
    confirmed = await answerConfirm(page, "広げる");
  }
  // 保存すると設定のページが描き直される。
  await expect(page.locator("#studio-access-form")).toHaveAttribute(
    "data-current-visibility",
    visibility
  );
  await page.goto(studioUrl);
  await expect(page.locator("#studio-visibility")).toHaveAttribute(
    "data-visibility",
    visibility
  );
  return confirmed;
}

test.describe("見える範囲を広げる", () => {
  test("members の間に出された限定公開の作品は外に出ず、出し直すと見える", async ({
    page,
    browser,
  }) => {
    test.slow();
    const title = `E2E 外に開く ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const studioUrl = `/studios/${id}`;
    await addCollection(page, { title: "展示" });
    const invite = await inviteUrl(page);

    const memberCtx = await memberContext(browser);
    const outsiderCtx = await browser.newContext();
    try {
      const member = await memberCtx.newPage();
      await joinAsMember(member, id, invite);
      const hidden = {
        id: await saveMemberSketch(member, id, "仲間内の作品"),
        title: "仲間内の作品",
      };
      const shown = {
        id: await saveMemberSketch(member, id, "公開の作品", "public"),
        title: "公開の作品",
      };

      // members の間は、作品を出すダイアログに外から見える旨の案内は無い。
      const first = await openEntryPanel(collection(member, "展示"));
      await expect(first.locator("[data-exposure-note]")).toHaveCount(0);
      await first.getByRole("button", { name: "やめる" }).click();
      await addOwn(member, "展示", hidden);
      await addOwn(member, "展示", shown);

      // 主催が広げる。これまでの限定公開の作品は外から見えないままだと示す。
      await page.reload();
      await expect(page.locator("#studio-visibility")).toHaveText(
        "主催とメンバーだけが見られます"
      );
      await openSettings(page, id);
      await expect(page.locator("[data-widening-note]")).toContainText(
        "見えないまま"
      );
      const message = await setAccess(page, "unlisted", "invite");
      expect(message).toContain("外からは見えないまま");
      await expect(page.locator("#studio-visibility")).toHaveText(
        "URL を知る人が見られます"
      );
      // 主催とメンバーには、出された作品が全部見える。
      await expect(entry(page, "展示", hidden.title)).toBeVisible();

      // 未ログインの人にもページが見える。共有キャッシュにも検索にも載せない。
      const outsider = await outsiderCtx.newPage();
      const response = await outsider.goto(studioUrl);
      expect(response?.status()).toBe(200);
      expect(response?.headers()["cache-control"]).toBe("private, no-store");
      await expect(outsider.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        /noindex/
      );
      await expect(outsider.locator("#studio-title")).toHaveText(title);
      await expect(entry(outsider, "展示", shown.title)).toBeVisible();
      await expect(entry(outsider, "展示", hidden.title)).toHaveCount(0);

      // 外の人には、作品を出す口も、主催向けの欄も、メンバーの名前も出さない。
      await expect(outsider.locator("[data-open-entry]")).toHaveCount(0);
      await expect(outsider.locator("#studio-role")).toHaveCount(0);
      await expect(outsider.locator("#studio-invite")).toHaveCount(0);
      await expect(outsider.locator("#studio-access")).toHaveCount(0);
      await expect(outsider.locator("#studio-hosts")).toContainText(
        FAKE_VIEWER.login
      );
      await expect(outsider.locator("#studio-members .count")).toHaveText("1");
      await expect(outsider.locator("#studio-members")).not.toContainText(
        FAKE_SECOND_VIEWER.login
      );
      // invite のままなので、参加には招待 URL が要ると伝える。
      await expect(outsider.locator("#studio-join-closed")).toContainText(
        "招待 URL"
      );

      // 外に開いたスタジオでは、作品を出す欄で外から見えることを知らせる。
      // 作者が出し直すと、そのときの範囲で記録し直され、外から見えるようになる。
      await member.reload();
      const reopened = await openEntryPanel(collection(member, "展示"));
      await expect(reopened.locator("[data-exposure-note]")).toContainText(
        "URL を知る人が見られます"
      );
      await chooseSketch(reopened, hidden.id);
      // 出せると描き直す (`location.reload()`)。描き直しを待ってから外を見る。
      const reloaded = member.waitForEvent("load");
      // 今の版を出しているので「出し直す」になる。
      await reopened
        .getByRole("button", { name: "出し直す", exact: true })
        .click();
      await reloaded;
      await outsider.reload();
      await expect(entry(outsider, "展示", hidden.title)).toBeVisible();

      // 所属者だけに戻せば、外の人には再び存在ごと見えない。
      await setAccess(page, "members", "invite");
      expect((await outsider.request.get(studioUrl)).status()).toBe(404);
    } finally {
      await memberCtx.close();
      await outsiderCtx.close();
    }
  });
});

test.describe("誰でも参加できるスタジオ", () => {
  test("未ログインの人がログインを挟んで、ページの「参加する」から参加できる", async ({
    page,
    browser,
  }) => {
    const title = `E2E 誰でも参加 ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const studioUrl = `/studios/${id}`;

    // 所属者だけのページは誰も「参加する」を押せないので、誰でもは選べない。
    await openSettings(page, id);
    const panel = page.locator("#studio-access");
    const open = panel.locator("input[name='joinPolicy'][value='open']");
    await expect(open).toBeDisabled();
    await panel.locator("input[name='visibility'][value='unlisted']").check();
    await expect(open).toBeEnabled();
    await page.reload();

    await setAccess(page, "unlisted", "open");

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await member.goto(studioUrl);
      await expect(member.locator("#studio-title")).toHaveText(title);

      // 同意ダイアログを挟んでログインし、スタジオページへ戻ってくる (#210)。
      await member.locator("#join-login").click();
      await completeLogin(member, () =>
        member.locator("#join-login-consent .account-consent-proceed").click()
      );
      await expect(member).toHaveURL(studioUrl);

      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
      await expect(member.locator("#studio-join")).toHaveCount(0);
      await expect(member.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
    } finally {
      await context.close();
    }
  });

  test("members のスタジオには鍵なしでは参加できず、ページも 404 のまま", async ({
    page,
    browser,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 鍵なし ${Date.now()}`,
    });

    const context = await memberContext(browser);
    try {
      const outsider = await context.newPage();
      await openEditor(outsider);
      await login(outsider);
      expect(
        await callApi(outsider, "POST", `/api/studios/${id}/join`, {})
      ).toBe(404);
      const response = await outsider.request.get(`/studios/${id}`);
      expect(response.status()).toBe(404);
      expect(response.headers()["cache-control"]).toBe("private, no-store");

      // 主催が組として成り立たない設定 (所属者だけ × 誰でも) を直に送っても断る。
      expect(
        await callApi(page, "PATCH", `/api/studios/${id}`, {
          visibility: "members",
          joinPolicy: "open",
        })
      ).toBe(400);
      // メンバーでない人は範囲を変えられない (存在も漏らさない 404)。
      expect(
        await callApi(outsider, "PATCH", `/api/studios/${id}`, {
          visibility: "unlisted",
          joinPolicy: "open",
        })
      ).toBe(404);
    } finally {
      await context.close();
    }
  });
});
