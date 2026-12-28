/**
 * 版に付ける作者のメモ (#1566 / ADR 1566)。
 *
 * ここでしか確かめられないのは、シークバーの札の中で書く・直す・消すが済むこと、開き直しても残ること、
 * ログインしていない人の画面に出ること、引っ込めた回のメモが作者以外へどこからも出ないこと。
 * 文の決まりは `apps/web/test/revision-notes.test.ts`。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
  wakeSketchCards,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

const code = (marker: string) =>
  `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;

const caption = (page: Page) => page.locator(".sketch-scrub-caption");
const field = (page: Page) =>
  page.getByRole("textbox", { name: "この版のメモ" });
const add = (page: Page) => page.getByRole("button", { name: "メモを書く" });
const edit = (page: Page) => page.getByRole("button", { name: "メモを直す" });
const dots = (page: Page) => page.locator(".sketch-scrub-note");
const range = (page: Page) => page.locator(".sketch-scrub-range");
const ready = (page: Page) =>
  expect(page.locator("#sketch-actions[data-ready]")).toBeAttached();

/** `count` 回に分けて 1 版ずつ書いた公開の作品。版の SHA を古い順に返す。 */
async function sessions(
  page: Page,
  title: string,
  count: number
): Promise<{ id: string; revisions: string[] }> {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(page, code("NOTE_V1"));
  const id = await saveNewSketch(page, title, "public");
  await waitForSeal(page, id);
  for (let n = 2; n <= count; n++) {
    await page.goto(`/edit?sketch=${id}`);
    await typeIntoEditor(page, code(`NOTE_V${n}`));
    await saveAgain(page);
    await waitForSeal(page, id);
  }
  const { revisions } = (await (
    await page.request.get(`/api/sketches/${id}/revisions`)
  ).json()) as { revisions: { revision: string }[] };
  return { id, revisions: revisions.map((r) => r.revision).reverse() };
}

test("札の中で書く・直す・消す。ログインしていない人にも見える", async ({
  page,
  browser,
}) => {
  const { id } = await sessions(page, "メモのある作品", 2);
  await page.goto(`/s/${id}`);
  await ready(page);
  await wakeSketchCards(page);
  await expect(caption(page)).toHaveText("履歴");
  await expect(dots(page)).toHaveCount(0);

  // 断られたら理由が出て、書いた文は残る。
  await add(page).click();
  await expect(field(page)).toBeFocused();
  await field(page).fill("/Users/someone/p5 から持ってきた");
  await page.keyboard.press("Enter");
  await expect(page.locator(".sketch-note-problem")).toHaveText(
    "端末のフォルダの場所が入っています。取り除いてください"
  );
  await expect(field(page)).toHaveValue("/Users/someone/p5 から持ってきた");
  await field(page).fill("色を変えた");
  await page.keyboard.press("Enter");
  await expect(caption(page)).toHaveText("色を変えた");
  await expect(edit(page)).toBeFocused();
  await expect(dots(page)).toHaveCount(1);
  await expect(range(page)).toHaveAttribute("aria-valuetext", /色を変えた$/);

  // 1 つ前の版にも、欄の外を押して保存する。
  await range(page).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(caption(page)).not.toHaveText("色を変えた");
  await add(page).click();
  await field(page).fill("書き始め");
  await range(page).focus();
  await expect(caption(page)).toHaveText("書き始め");
  await expect(dots(page)).toHaveCount(2);

  // 直すのをやめたら、元のまま。
  await edit(page).click();
  await expect(field(page)).toHaveValue("書き始め");
  await field(page).fill("やめる");
  await page.keyboard.press("Escape");
  await expect(caption(page)).toHaveText("書き始め");

  await page.goto(`/s/${id}`);
  await ready(page);
  await wakeSketchCards(page);
  await expect(caption(page)).toHaveText("色を変えた");
  await expect(dots(page)).toHaveCount(2);

  const anonymous = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const guest = await anonymous.newPage();
    let asked = 0;
    guest.on("request", (request) => {
      if (request.url().endsWith("/notes")) asked += 1;
    });
    await guest.goto(`/s/${id}`);
    await ready(guest);
    await expect(caption(guest)).toHaveText("色を変えた");
    await expect(dots(guest)).toHaveCount(2);
    await expect(guest.locator("[data-note-edit]")).toBeHidden();
    expect(asked).toBe(0);
  } finally {
    await anonymous.close();
  }

  // 空にすると消える。
  await edit(page).click();
  await field(page).fill("");
  await page.keyboard.press("Enter");
  await expect(caption(page)).toHaveText("履歴");
  await page.goto(`/s/${id}`);
  await ready(page);
  await expect(dots(page)).toHaveCount(1);
});

test("引っ込めた回のメモは、作者以外にはどこからも返らない", async ({
  page,
  playwright,
}) => {
  const { id, revisions } = await sessions(page, "引っ込めるメモ", 3);
  const [first = "", , last = ""] = revisions;
  const headers = { Origin: WEB_ORIGIN };
  const noteUrl = (sha: string) =>
    `${WEB_ORIGIN}/api/sketches/${id}/revisions/${sha}/note`;
  for (const [sha, note] of [
    [first, "SECRET_NOTE"],
    [last, "OPEN_NOTE"],
  ] as const)
    expect(
      (await page.request.put(noteUrl(sha), { headers, data: { note } })).ok()
    ).toBe(true);
  const hidden = await page.request.put(
    `${WEB_ORIGIN}/api/sketches/${id}/sessions/1`,
    { headers, data: { hidden: true } }
  );
  expect(hidden.status()).toBe(204);

  const anonymous = await playwright.request.newContext({
    baseURL: WEB_ORIGIN,
  });
  try {
    for (const path of [`/s/${id}`, `/api/sketches/${id}/revisions`]) {
      const text = await (await anonymous.get(path)).text();
      expect(text.includes("OPEN_NOTE"), path).toBe(true);
      expect(text.includes("SECRET_NOTE"), path).toBe(false);
    }
    expect((await anonymous.get(`/api/sketches/${id}/notes`)).status()).toBe(
      401
    );
    expect(
      (
        await anonymous.put(noteUrl(last), { headers, data: { note: "x" } })
      ).status()
    ).toBe(401);
  } finally {
    await anonymous.dispose();
  }
  expect(
    await (await page.request.get(`/api/sketches/${id}/notes`)).text()
  ).toContain("SECRET_NOTE");

  // 秘密は API でも断り、持っていない版は 404。
  const secret = await page.request.put(noteUrl(last), {
    headers,
    data: { note: `ghp_${"aB3".repeat(12)}` },
  });
  expect(secret.status()).toBe(400);
  expect(await secret.json()).toMatchObject({ error: "note_secret" });
  const missing = await page.request.put(noteUrl("f".repeat(40)), {
    headers,
    data: { note: "x" },
  });
  expect(missing.status()).toBe(404);

  // Dev だけ。本番には API も画面の入口も無い。
  const production = { ...headers, "X-Test-Environment": "production" };
  const closed = await page.request.put(noteUrl(last), {
    headers: production,
    data: { note: "x" },
  });
  expect(closed.status()).toBe(404);
  const html = await (
    await page.request.get(`/s/${id}`, { headers: production })
  ).text();
  expect(html.includes("OPEN_NOTE")).toBe(false);
  expect(html.includes("data-note-edit")).toBe(false);
});
