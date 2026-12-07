/**
 * スタジオ (#207 / #282) の e2e で共有する手順。`studios.spec.ts` と `studio-collections.spec.ts`。
 *
 * 主催は `FAKE_VIEWER` (e2e-user)、メンバーは `FAKE_SECOND_VIEWER` (e2e-second)。
 * メンバーは別のブラウザ文脈で動かす (cookie が混ざらないように)。スタジオはテストごとに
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

export const STUDIOS_PATH = "/studios";

/** 主催としてスタジオを作り、そのスタジオのページに居る状態にする。ID を返す。 */
export async function createStudioAsHost(
  page: Page,
  fields: { title: string; description?: string }
): Promise<string> {
  await openEditor(page);
  await login(page);
  await page.goto(STUDIOS_PATH);

  const form = page.locator("#studio-create-form");
  await form.getByLabel("タイトル").fill(fields.title);
  if (fields.description !== undefined) {
    await form.getByLabel("説明 (任意)").fill(fields.description);
  }
  await form.getByRole("button", { name: "作る" }).click();

  await expect(page).toHaveURL(/\/studios\/[A-Za-z0-9_-]{16}$/);
  await expect(page.locator("#studio-title")).toHaveText(fields.title);
  return new URL(page.url()).pathname.split("/")[2] ?? "";
}

/** 主催のスタジオページに出ている招待 URL。 */
export async function inviteUrl(page: Page): Promise<string> {
  return page.locator("#studio-invite input[data-invite-url]").inputValue();
}

/**
 * メンバー役のブラウザ文脈。偽 GitHub が 2 人目の利用者でログインさせるよう、
 * 認可画面に届く cookie を先に置いておく (`loginAsSecondViewer` と同じ仕掛け)。
 */
export async function memberContext(browser: Browser): Promise<BrowserContext> {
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
 * メンバーとしてログインして招待 URL から参加し、スタジオページに居る状態にする。
 * エディタを開いた状態から始めるので、そのまま作品を作れる。
 */
export async function joinAsMember(
  member: Page,
  studioId: string,
  invite: string
): Promise<void> {
  await openEditor(member);
  await login(member);
  await member.goto(invite);
  await member.getByRole("button", { name: "参加する" }).click();
  await expect(member).toHaveURL(`/studios/${studioId}`);
}
