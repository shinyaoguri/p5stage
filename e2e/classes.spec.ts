/**
 * クラス (#207 / ADR 0035) — 作成・招待・クラスページ。
 *
 * 確かめる約束は 3 つ。
 *
 * - **クラスページは所属者にだけ見える** (未ログインにも、ログインしていても
 *   所属していない人にも 404)。応答は共有キャッシュに載せない
 * - 招待 URL を受け取った人は、未ログインでもログインを挟んで招待ページへ戻り、
 *   学生として参加できる (ログイン後の戻り先 — #210)
 * - 招待 URL を作り直すと、古い URL はその場で使えなくなる。参加済みの学生は残る
 *
 * 教員は `FAKE_VIEWER` (e2e-user)、学生は `FAKE_SECOND_VIEWER` (e2e-second)。
 * 学生は別のブラウザ文脈で動かす (cookie が混ざらないように)。クラスはテストごとに
 * 作るので、並列に走るほかのテストとは触る行が重ならない。
 */

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  FAKE_LOGIN_COOKIE,
  FAKE_SECOND_VIEWER,
  FAKE_VIEWER,
} from "./fake-github/viewer";
import { login, openEditor } from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

const CLASSES_PATH = "/classes";

/** 形は正しいが、どこにも無いクラス ID と鍵。 */
const MISSING_CLASS_ID = "NoSuchClass00000";
const MISSING_TOKEN = "NoSuchInviteToken0000000";

/** 教員としてクラスを作り、そのクラスのページに居る状態にする。ID を返す。 */
async function createClassAsTeacher(
  page: Page,
  fields: { title: string; term?: string; description?: string }
): Promise<string> {
  await openEditor(page);
  await login(page);
  await page.goto(CLASSES_PATH);

  const form = page.locator("#class-create-form");
  await form.getByLabel("タイトル").fill(fields.title);
  if (fields.term !== undefined) {
    await form.getByLabel("学期 (任意)").fill(fields.term);
  }
  if (fields.description !== undefined) {
    await form.getByLabel("説明 (任意)").fill(fields.description);
  }
  await form.getByRole("button", { name: "作る" }).click();

  await expect(page).toHaveURL(/\/c\/[A-Za-z0-9_-]{16}$/);
  await expect(page.locator("#class-title")).toHaveText(fields.title);
  return new URL(page.url()).pathname.split("/")[2] ?? "";
}

/** 教員のクラスページに出ている招待 URL。 */
async function inviteUrl(page: Page): Promise<string> {
  return page.locator("#class-invite input[data-invite-url]").inputValue();
}

/**
 * 学生役のブラウザ文脈。偽 GitHub が 2 人目の利用者でログインさせるよう、
 * 認可画面に届く cookie を先に置いておく (`loginAsSecondViewer` と同じ仕掛け)。
 */
async function studentContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: FAKE_LOGIN_COOKIE,
      value: FAKE_SECOND_VIEWER.login,
      url: FAKE_GITHUB_ORIGIN,
    },
  ]);
  return context;
}

test.describe("クラスを作る", () => {
  test("作ったクラスのページに移り、教員として見える", async ({ page }) => {
    const title = `E2E クラス ${Date.now()}`;
    const id = await createClassAsTeacher(page, {
      title,
      term: "2027 前期",
      description: "1 行目\n2 行目",
    });

    await expect(page.locator("#class-term")).toHaveText("2027 前期");
    // 説明はプレーンテキストで、改行だけを保つ (ADR 0035 の決定 6)。
    await expect(page.locator("#class-description")).toHaveText(
      "1 行目\n2 行目",
      { useInnerText: true }
    );
    await expect(page.locator("#class-role")).toHaveText("あなたは教員です");
    await expect(page.locator("#class-teachers")).toContainText(
      FAKE_VIEWER.login
    );
    await expect(page.locator("#class-students .count")).toHaveText("0");
    await expect(page.locator("#class-collections")).toContainText(
      "コレクションはまだありません"
    );
    expect(await inviteUrl(page)).toMatch(
      new RegExp(`/c/${id}/join/[A-Za-z0-9_-]{24}$`)
    );

    // 一覧の「教えているクラス」に並ぶ。
    await page.goto(CLASSES_PATH);
    const link = page
      .locator("#classes-teaching")
      .getByRole("link", { name: new RegExp(title) });
    await expect(link).toHaveAttribute("href", `/c/${id}`);
  });

  test("タイトルが空なら作らずに理由を出す", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.goto(CLASSES_PATH);

    const form = page.locator("#class-create-form");
    // ブラウザの required を外して、サーバの検査まで届かせる。
    await form
      .getByLabel("タイトル")
      .evaluate((input) => input.removeAttribute("required"));
    await form.getByLabel("タイトル").fill("   ");
    await form.getByRole("button", { name: "作る" }).click();

    await expect(form.locator("[data-form-status]")).toHaveText(
      "タイトルを入れてください"
    );
    await expect(page).toHaveURL(CLASSES_PATH);
  });

  test("教員はクラスの情報を書き換えられる", async ({ page }) => {
    const id = await createClassAsTeacher(page, {
      title: `E2E 編集前 ${Date.now()}`,
    });

    const renamed = `E2E 編集後 ${Date.now()}`;
    await page.locator("#class-edit summary").click();
    const form = page.locator("#class-edit-form");
    await form.getByLabel("タイトル").fill(renamed);
    await form.getByLabel("学期 (任意)").fill("2027 後期");
    await form.getByRole("button", { name: "保存" }).click();

    await expect(page.locator("#class-title")).toHaveText(renamed);
    await expect(page.locator("#class-term")).toHaveText("2027 後期");
    await expect(page).toHaveURL(`/c/${id}`);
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
    const link = header.getByRole("link", { name: "クラス" });
    await expect(link).toHaveAttribute("href", CLASSES_PATH);
    await link.click();

    await expect(page).toHaveURL(CLASSES_PATH);
    await expect(page.locator("h1")).toHaveText("クラス");
  });
});

test.describe("見える範囲", () => {
  test("未ログインには一覧を出さず、共有キャッシュにも載せない", async ({
    request,
  }) => {
    const response = await request.get(CLASSES_PATH);
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(await response.text()).toContain("ログインすると");
  });

  test("無いクラス・合わない鍵は 404", async ({ request }) => {
    for (const path of [
      `/c/${MISSING_CLASS_ID}`,
      `/c/${MISSING_CLASS_ID}/join/${MISSING_TOKEN}`,
      // 形の違う値は D1 まで持って行かずに 404。
      "/c/short",
      `/c/${MISSING_CLASS_ID}/join/short`,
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
  test("未ログインの学生がログインを挟んで参加し、所属者だけがクラスを見られる", async ({
    page,
    browser,
  }) => {
    const title = `E2E 招待 ${Date.now()}`;
    const id = await createClassAsTeacher(page, { title, term: "2027 前期" });
    const classUrl = `/c/${id}`;
    const invite = await inviteUrl(page);
    const invitePath = new URL(invite).pathname;

    const context = await studentContext(browser);
    try {
      const student = await context.newPage();

      // 所属していない人には、ログインしていなくてもクラスページは無い。
      const outsider = await student.request.get(classUrl);
      expect(outsider.status()).toBe(404);
      expect(outsider.headers()["cache-control"]).toBe("private, no-store");

      // 招待ページ: どのクラスかは分かり、ログインへ進める。
      const response = await student.goto(invite);
      expect(response?.status()).toBe(200);
      expect(response?.headers()["cache-control"]).toBe("private, no-store");
      await expect(student.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        /noindex/
      );
      await expect(student.locator("#join-class-title")).toHaveText(title);
      await expect(student.locator("main")).toContainText(FAKE_VIEWER.login);

      // 同意ダイアログを挟んでログインし、招待ページへ戻ってくる (#210)。
      await student.locator("#join-login").click();
      await student
        .locator("#join-login-consent .account-consent-proceed")
        .click();
      await expect(student).toHaveURL(invitePath);

      // ログインしても、参加するまではクラスページは見えない。
      expect((await student.request.get(classUrl)).status()).toBe(404);

      await expect(student.locator("main")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await student.getByRole("button", { name: "参加する" }).click();

      await expect(student).toHaveURL(classUrl);
      await expect(student.locator("#class-title")).toHaveText(title);
      await expect(student.locator("#class-role")).toHaveText(
        "あなたは学生です"
      );
      // 招待 URL と編集は教員だけ。
      await expect(student.locator("#class-invite")).toHaveCount(0);
      await expect(student.locator("#class-edit")).toHaveCount(0);
      await expect(student.locator("#class-students")).toContainText(
        FAKE_SECOND_VIEWER.login
      );

      // 学生の一覧の「参加しているクラス」に並ぶ。
      await student.goto(CLASSES_PATH);
      await expect(
        student
          .locator("#classes-attending")
          .getByRole("link", { name: new RegExp(title) })
      ).toHaveAttribute("href", classUrl);

      // 参加済みの人が招待 URL を踏み直すと、クラスページへ送られる (行は増えない)。
      await student.goto(invite);
      await expect(student).toHaveURL(classUrl);

      // 教員の側にも学生が並ぶ。
      await page.reload();
      await expect(page.locator("#class-students .count")).toHaveText("1");
      await expect(page.locator("#class-students")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
    } finally {
      await context.close();
    }
  });

  test("招待 URL を作り直すと、古い URL は使えず、参加済みの学生は残る", async ({
    page,
    browser,
  }) => {
    const id = await createClassAsTeacher(page, {
      title: `E2E 作り直し ${Date.now()}`,
    });
    const classUrl = `/c/${id}`;
    const oldInvite = await inviteUrl(page);

    // 学生を 1 人参加させておく (ログイン済みの文脈から)。
    const context = await studentContext(browser);
    try {
      const student = await context.newPage();
      await openEditor(student);
      await login(student);
      await student.goto(oldInvite);
      await student.getByRole("button", { name: "参加する" }).click();
      await expect(student).toHaveURL(classUrl);

      // 作り直す。確認には「今の URL が使えなくなる」と出す。
      page.once("dialog", (dialog) => {
        expect(dialog.message()).toContain("今の URL はすぐに使えなくなります");
        void dialog.accept();
      });
      await page
        .locator("#class-invite")
        .getByRole("button", { name: "作り直す" })
        .click();
      await expect(page.locator("#class-invite [data-form-status]")).toHaveText(
        /作り直しました/
      );
      const newInvite = await inviteUrl(page);
      expect(newInvite).not.toBe(oldInvite);

      // 古い URL は誰にとっても無い。新しい URL は生きている。
      expect(
        (await page.request.get(oldInvite, { maxRedirects: 0 })).status()
      ).toBe(404);
      expect(
        (await student.request.get(oldInvite, { maxRedirects: 0 })).status()
      ).toBe(404);
      // 参加済みの学生は、新しい URL ではクラスページへ送られる。
      const again = await student.request.get(newInvite, { maxRedirects: 0 });
      expect(again.status()).toBe(303);
      expect(again.headers()["location"]).toBe(classUrl);

      // 参加済みの学生はそのまま中を見られる。
      const inside = await student.goto(classUrl);
      expect(inside?.status()).toBe(200);
      await expect(student.locator("#class-role")).toHaveText(
        "あなたは学生です"
      );
    } finally {
      await context.close();
    }
  });

  test("学生は招待 URL を作り直せず、クラスも書き換えられない", async ({
    page,
    browser,
  }) => {
    const title = `E2E 学生の書き換え ${Date.now()}`;
    const id = await createClassAsTeacher(page, { title });
    const invite = await inviteUrl(page);

    const context = await studentContext(browser);
    try {
      const student = await context.newPage();
      await openEditor(student);
      await login(student);
      await student.goto(invite);
      await student.getByRole("button", { name: "参加する" }).click();
      await expect(student).toHaveURL(`/c/${id}`);

      // 画面には出ていない口を、ページの中から直に叩く (出どころの検査は通る)。
      const statuses = await student.evaluate(async (classId) => {
        const patch = (body: unknown) =>
          fetch(`/api/classes/${classId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }).then((response) => response.status);
        return [
          await patch({ regenerateInvite: true }),
          await patch({ title: "乗っ取り" }),
        ];
      }, id);
      // 教員でなければ「無い」と同じ。
      expect(statuses).toEqual([404, 404]);

      await page.reload();
      await expect(page.locator("#class-title")).toHaveText(title);
      expect(await inviteUrl(page)).toBe(invite);
    } finally {
      await context.close();
    }
  });
});
