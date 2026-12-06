/**
 * クラス (#207) の e2e で共有する手順。`classes.spec.ts` と `class-collections.spec.ts`。
 *
 * 教員は `FAKE_VIEWER` (e2e-user)、学生は `FAKE_SECOND_VIEWER` (e2e-second)。
 * 学生は別のブラウザ文脈で動かす (cookie が混ざらないように)。クラスはテストごとに
 * 作るので、並列に走るほかのテストとは触る行が重ならない。
 */

import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { FAKE_LOGIN_COOKIE, FAKE_SECOND_VIEWER } from "./fake-github/viewer";
import { login, openEditor } from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

export const CLASSES_PATH = "/classes";

/** 教員としてクラスを作り、そのクラスのページに居る状態にする。ID を返す。 */
export async function createClassAsTeacher(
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
export async function inviteUrl(page: Page): Promise<string> {
  return page.locator("#class-invite input[data-invite-url]").inputValue();
}

/**
 * 学生役のブラウザ文脈。偽 GitHub が 2 人目の利用者でログインさせるよう、
 * 認可画面に届く cookie を先に置いておく (`loginAsSecondViewer` と同じ仕掛け)。
 */
export async function studentContext(
  browser: Browser
): Promise<BrowserContext> {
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

/**
 * 学生としてログインして招待 URL から参加し、クラスページに居る状態にする。
 * エディタを開いた状態から始めるので、そのまま作品を作れる。
 */
export async function joinAsStudent(
  student: Page,
  classId: string,
  invite: string
): Promise<void> {
  await openEditor(student);
  await login(student);
  await student.goto(invite);
  await student.getByRole("button", { name: "参加する" }).click();
  await expect(student).toHaveURL(`/c/${classId}`);
}
