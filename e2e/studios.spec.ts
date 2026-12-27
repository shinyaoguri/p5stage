/**
 * スタジオ (#207 / #282、ADR 0035・0043) — 作成・招待・スタジオページ・旧 URL の転送。
 *
 * 確かめる約束は 4 つ。
 *
 * - **スタジオページは所属者にだけ見える** (未ログインにも、ログインしていても
 *   所属していない人にも 404)。応答は共有キャッシュに載せない
 * - 招待 URL を受け取った人は、未ログインでもログインを挟んで招待ページへ戻り、
 *   メンバーとして参加できる (ログイン後の戻り先 — #210)
 * - 招待 URL を作り直すと、古い URL はその場で使えなくなる。参加済みのメンバーは残る
 * - クラスの頃の URL (`/classes`・`/c/<id>`・`/c/<id>/join/<token>`) は、新しい URL へ
 *   301 で転送する。すでに配られた招待 URL でも参加できる (ADR 0043 の決定 1)
 *
 * 主催とメンバーの役の割り振りと共有の手順は `studio-helpers.ts`。
 */

import { expect, test } from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import { answerConfirm, completeLogin, login, openEditor } from "./helpers";
import {
  autoSaved,
  STUDIOS_PATH,
  createStudioAsHost,
  formsReady,
  inviteUrl,
  memberContext,
  openSettings,
} from "./studio-helpers";

/** 形は正しいが、どこにも無いスタジオ ID と鍵。 */
const MISSING_STUDIO_ID = "NoSuchStudio0000";
const MISSING_TOKEN = "NoSuchInviteToken0000000";

test.describe("スタジオを作る", () => {
  test("作ったスタジオのページに移り、主催として見える", async ({ page }) => {
    const title = `E2E スタジオ ${Date.now()}`;
    const id = await createStudioAsHost(page, {
      title,
      description: "2027 前期\n2 行目",
    });

    // 説明は Markdown で、改行はそのまま改行になる (ADR 0056)。
    // 時期は説明に書く (学期の項目は持たない — ADR 0043 の決定 4)。
    await expect(page.locator("#studio-description")).toHaveText(
      "2027 前期\n2 行目",
      { useInnerText: true }
    );
    await expect(page.locator("#studio-role")).toHaveText("あなたは主催です");
    await expect(page.locator("#studio-hosts")).toContainText(
      FAKE_VIEWER.login
    );
    await expect(page.locator("#studio-members .count")).toHaveText("0");
    await expect(page.locator("#studio-collections")).toContainText(
      "コレクションはまだありません"
    );
    expect(await inviteUrl(page)).toMatch(
      new RegExp(`/studios/${id}/join/[A-Za-z0-9_-]{24}$`)
    );

    // 一覧の「主催しているスタジオ」に並ぶ。
    await page.goto(STUDIOS_PATH);
    const link = page
      .locator("#studios-hosting")
      .getByRole("link", { name: new RegExp(title) });
    await expect(link).toHaveAttribute("href", `/studios/${id}`);
  });

  test("学期の入力欄は無い", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(STUDIOS_PATH);

    const form = page.locator("#studio-create-form");
    await expect(form.locator("input[name='title']")).toBeVisible();
    await expect(form.locator("[name='term']")).toHaveCount(0);
    await expect(form).not.toContainText("学期");
  });

  test("タイトルが空なら作らずに理由を出す", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(STUDIOS_PATH);

    const form = page.locator("#studio-create-form");
    // ブラウザの required を外して、サーバの検査まで届かせる。
    await form
      .getByLabel("タイトル")
      .evaluate((input) => input.removeAttribute("required"));
    await form.getByLabel("タイトル").fill("   ");
    await form.getByRole("button", { name: "作る" }).click();

    await expect(form.locator("[data-form-status]")).toHaveText(
      "タイトルを入れてください"
    );
    await expect(page).toHaveURL(STUDIOS_PATH);
  });

  test("主催はスタジオの情報を書き換えられる", async ({ page }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 編集前 ${Date.now()}`,
    });

    const renamed = `E2E 編集後 ${Date.now()}`;
    // スタジオ全体の管理は設定のページにある (#397)。見出しの「設定」から行く。
    await page.locator("#studio-settings-link").click();
    await expect(page).toHaveURL(`/studios/${id}/settings`);
    await formsReady(page);
    const form = page.locator("#studio-edit-form");
    await expect(form.locator("[name='term']")).toHaveCount(0);
    await form.getByLabel("タイトル").fill(renamed);
    await form.getByLabel("説明 (任意)").fill("12/14 開催");
    await autoSaved(page.locator("#studio-edit"));
    // 押さなくても保存され、パンくずにも新しい名前が出る。
    await expect(page.locator("#studio-back")).toHaveText(renamed);

    await page.locator("#studio-back").click();
    await expect(page.locator("#studio-title")).toHaveText(renamed);
    await expect(page.locator("#studio-description")).toHaveText("12/14 開催");
    await expect(page).toHaveURL(`/studios/${id}`);
  });

  test("ヘッダーのアカウントメニューから一覧へ辿り着ける", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto("/@e2e-author");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();

    const header = page.locator("header.site-header");
    await header.getByRole("button", { name: /アカウントのメニュー/ }).click();
    // ヘッダーのナビにも公開のスタジオの一覧への「スタジオ」がある (ADR 0155)。自分のスタジオは
    // アカウントのメニューの中の方。
    const link = header
      .locator("#site-account-menu")
      .getByRole("link", { name: "スタジオ" });
    await expect(link).toHaveAttribute("href", STUDIOS_PATH);
    await link.click();

    await expect(page).toHaveURL(STUDIOS_PATH);
    await expect(page.locator("h1")).toHaveText("スタジオ");
  });
});

test.describe("見える範囲", () => {
  test("未ログインには一覧を出さず、共有キャッシュにも載せない", async ({
    request,
  }) => {
    const response = await request.get(STUDIOS_PATH);
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(await response.text()).toContain("ログインすると");
  });

  test("無いスタジオ・合わない鍵は 404", async ({ request }) => {
    for (const path of [
      `/studios/${MISSING_STUDIO_ID}`,
      `/studios/${MISSING_STUDIO_ID}/join/${MISSING_TOKEN}`,
      // 形の違う値は D1 まで持って行かずに 404。
      "/studios/short",
      `/studios/${MISSING_STUDIO_ID}/join/short`,
    ]) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(404);
      expect(response.headers()["cache-control"], path).toBe(
        "private, no-store"
      );
    }
  });
});

test.describe("招待 URL で参加する", () => {
  test("未ログインの人がログインを挟んで参加し、所属者だけがスタジオを見られる", async ({
    page,
    browser,
  }) => {
    const title = `E2E 招待 ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const studioUrl = `/studios/${id}`;
    const invite = await inviteUrl(page);
    const invitePath = new URL(invite).pathname;

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();

      // 所属していない人には、ログインしていなくてもスタジオページは無い。
      const outsider = await member.request.get(studioUrl);
      expect(outsider.status()).toBe(404);
      expect(outsider.headers()["cache-control"]).toBe("private, no-store");

      // 招待ページ: どのスタジオかは分かり、ログインへ進める。
      const response = await member.goto(invite);
      expect(response?.status()).toBe(200);
      expect(response?.headers()["cache-control"]).toBe("private, no-store");
      await expect(member.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        /noindex/
      );
      await expect(member.locator("#join-studio-title")).toHaveText(title);
      await expect(member.locator("main")).toContainText(
        `主催: ${FAKE_VIEWER.login}`
      );

      // 同意ダイアログを挟んでログインし、招待ページへ戻ってくる (#210)。
      // 利用規約に未同意なら同意の画面も挟んでから戻る (#290)。
      await member.locator("#join-login").click();
      await completeLogin(member, () =>
        member.locator("#join-login-consent .account-consent-proceed").click()
      );
      await expect(member).toHaveURL(invitePath);

      // ログインしても、参加するまではスタジオページは見えない。
      expect((await member.request.get(studioUrl)).status()).toBe(404);

      await expect(member.locator("main")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await member.getByRole("button", { name: "参加する" }).click();

      await expect(member).toHaveURL(studioUrl);
      await expect(member.locator("#studio-title")).toHaveText(title);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
      // 招待 URL と設定は主催だけ。設定のページはメンバーには無い (404)。
      await expect(member.locator("#studio-invite")).toHaveCount(0);
      await expect(member.locator("#studio-settings-link")).toHaveCount(0);
      expect((await member.request.get(`${studioUrl}/settings`)).status()).toBe(
        404
      );
      await expect(member.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );

      // メンバーの一覧の「参加しているスタジオ」に並ぶ。
      await member.goto(STUDIOS_PATH);
      await expect(
        member
          .locator("#studios-joined")
          .getByRole("link", { name: new RegExp(title) })
      ).toHaveAttribute("href", studioUrl);

      // 参加済みの人が招待 URL を踏み直すと、スタジオページへ送られる (行は増えない)。
      await member.goto(invite);
      await expect(member).toHaveURL(studioUrl);

      // 主催の側にもメンバーが並ぶ。
      await page.reload();
      await expect(page.locator("#studio-members .count")).toHaveText("1");
      await expect(page.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
    } finally {
      await context.close();
    }
  });

  test("招待 URL を作り直すと、古い URL は使えず、参加済みのメンバーは残る", async ({
    page,
    browser,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 作り直し ${Date.now()}`,
    });
    const studioUrl = `/studios/${id}`;
    const oldInvite = await inviteUrl(page);

    // メンバーを 1 人参加させておく (ログイン済みの文脈から)。
    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await openEditor(member);
      await login(member);
      await member.goto(oldInvite);
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member).toHaveURL(studioUrl);

      // 設定で作り直す。確認には「今の URL が使えなくなる」と出す。
      await openSettings(page, id);
      await page
        .locator("#studio-invite")
        .getByRole("button", { name: "作り直す" })
        .click();
      const regenerateMessage = await answerConfirm(page, "作り直す");
      expect(regenerateMessage).toContain("今の URL はすぐに使えなくなります");
      expect(regenerateMessage).toContain("参加済みのメンバー");
      await expect(
        page.locator("#studio-invite [data-form-status]")
      ).toHaveText(/作り直しました/);
      const newInvite = await inviteUrl(page);
      expect(newInvite).not.toBe(oldInvite);

      // 古い URL は誰にとっても無い。新しい URL は生きている。
      expect(
        (await page.request.get(oldInvite, { maxRedirects: 0 })).status()
      ).toBe(404);
      expect(
        (await member.request.get(oldInvite, { maxRedirects: 0 })).status()
      ).toBe(404);
      // 参加済みのメンバーは、新しい URL ではスタジオページへ送られる。
      const again = await member.request.get(newInvite, { maxRedirects: 0 });
      expect(again.status()).toBe(303);
      expect(again.headers()["location"]).toBe(studioUrl);

      // 参加済みのメンバーはそのまま中を見られる。
      const inside = await member.goto(studioUrl);
      expect(inside?.status()).toBe(200);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
    } finally {
      await context.close();
    }
  });

  test("メンバーは招待 URL を作り直せず、スタジオも書き換えられない", async ({
    page,
    browser,
  }) => {
    const title = `E2E メンバーの書き換え ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await openEditor(member);
      await login(member);
      await member.goto(invite);
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member).toHaveURL(`/studios/${id}`);

      // 画面には出ていない口を、ページの中から直に叩く (出どころの検査は通る)。
      const statuses = await member.evaluate(async (studioId) => {
        const patch = (body: unknown) =>
          fetch(`/api/studios/${studioId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }).then((response) => response.status);
        return [
          await patch({ regenerateInvite: true }),
          await patch({ title: "乗っ取り" }),
        ];
      }, id);
      // 主催でなければ「無い」と同じ。
      expect(statuses).toEqual([404, 404]);

      await page.reload();
      await expect(page.locator("#studio-title")).toHaveText(title);
      expect(await inviteUrl(page)).toBe(invite);
    } finally {
      await context.close();
    }
  });
});

test.describe("クラスの頃の URL", () => {
  test("一覧・スタジオページ・招待 URL は新しい URL へ 301 で転送する", async ({
    request,
  }) => {
    const cases: [string, string][] = [
      ["/classes", STUDIOS_PATH],
      [`/c/${MISSING_STUDIO_ID}`, `/studios/${MISSING_STUDIO_ID}`],
      [
        `/c/${MISSING_STUDIO_ID}/join/${MISSING_TOKEN}`,
        `/studios/${MISSING_STUDIO_ID}/join/${MISSING_TOKEN}`,
      ],
    ];
    for (const [legacy, target] of cases) {
      const response = await request.get(legacy, { maxRedirects: 0 });
      expect(response.status(), legacy).toBe(301);
      expect(response.headers()["location"], legacy).toBe(target);
      // 招待の鍵が URL に入るので、転送も共有キャッシュに載せない。
      expect(response.headers()["cache-control"], legacy).toBe(
        "private, no-store"
      );
    }

    // クラスの URL の形でないものは転送しない (ふだんどおり 404)。
    const other = await request.get(`/c/${MISSING_STUDIO_ID}/edit`, {
      maxRedirects: 0,
    });
    expect(other.status()).toBe(404);
  });

  test("配り済みの招待 URL (クラスの頃の形) からも参加できる", async ({
    page,
    browser,
  }) => {
    const title = `E2E 旧招待 ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const token =
      new URL(await inviteUrl(page)).pathname.split("/").pop() ?? "";
    const legacyInvite = `/c/${id}/join/${token}`;

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await openEditor(member);
      await login(member);

      await member.goto(legacyInvite);
      await expect(member).toHaveURL(`/studios/${id}/join/${token}`);
      await expect(member.locator("#join-studio-title")).toHaveText(title);
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member).toHaveURL(`/studios/${id}`);

      // クラスの頃のページの URL も、参加した後は中へ届く。
      await member.goto(`/c/${id}`);
      await expect(member).toHaveURL(`/studios/${id}`);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
    } finally {
      await context.close();
    }
  });
});
