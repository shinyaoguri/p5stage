/**
 * 利用者が持つコレクション (#1526 / ADR 1526)。
 *
 * 作る・作品を足す・並べ替える・読む・公開するが、プロフィールからひと続きでできること。
 * 誰に何が見えるかの細かい線引きは `apps/web/test/user-collections.test.ts` が確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  login,
  openEditor,
  openInspector,
  replaceEditorContent,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { FAKE_VIEWER } from "./fake-github/viewer";
import { WEB_ORIGIN } from "./origins";
import { memberContext } from "./studio-helpers";

const OWN = `/@${FAKE_VIEWER.login}`;
/** 種の作者の公開の作品 (e2e/seed.sql)。 */
const OTHERS = "/@e2e-author/E2EPublicSketch0";

async function saveExplained(page: Page, title: string, shade: number) {
  await openEditor(page);
  await typeIntoEditor(
    page,
    `function setup(){ createCanvas(80,80); background(${shade}); noLoop(); }`
  );
  await openInspector(page, "readme");
  await page.locator("#readme-start").click();
  await replaceEditorContent(page, `# ${title}の描き方`);
  const id = await saveNewSketch(page, title, "public");
  await waitForSeal(page, id);
  return id;
}

const titles = (page: Page) =>
  page.locator("[data-entries] .card-title").allInnerTexts();

test("自分のコレクションを作り、作品を並べて、解説を順に読める", async ({
  page,
  browser,
}) => {
  test.slow();
  await openEditor(page);
  await login(page);
  const stamp = Date.now();
  const names = [`円 ${stamp}`, `四角 ${stamp}`];
  const [circle, square] = [
    await saveExplained(page, names[0]!, 11),
    await saveExplained(page, names[1]!, 99),
  ];

  // プロフィールのタブから作ると、名前を付ける所まで開く。
  await page.goto(OWN);
  await page.locator("[data-collections-tab]").click();
  await page.getByRole("button", { name: "新しいコレクション" }).click();
  const edit = page.locator("[data-edit-dialog]");
  await expect(edit).toBeVisible();
  const title = `図形の描き方 ${stamp}`;
  await page.keyboard.type(title);
  await edit.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("h1")).toHaveText(title);
  await expect(page.locator("[data-unlisted-mark]")).toBeVisible();
  const url = page.url();

  // 自分の作品は選び、ほかの人の公開の作品は URL で足す。
  const add = page.locator("[data-add-dialog]");
  const openAdd = page.getByRole("button", { name: "作品を足す" });
  await openAdd.click();
  await expect(add.locator("[data-add-submit]")).toBeDisabled();
  await add.locator(`input[value='${square}']`).check();
  await add.locator(`input[value='${circle}']`).check();
  await add.locator("[data-add-submit]").click();
  await expect(page.locator("[data-entries] .card")).toHaveCount(2);
  await openAdd.click();
  // 置いた作品は候補から消える。
  await expect(add.locator(`input[value='${circle}']`)).toHaveCount(0);
  await add
    .locator("[name='reference']")
    .fill(new URL(OTHERS, page.url()).href);
  await add.locator("[data-add-submit]").click();
  await expect(page.locator("[data-entries] .card")).toHaveCount(3);

  // 並べ替えて 1 つ外す。
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const rows = edit.locator("[data-order-item]");
  const first = await rows.first().getAttribute("data-order-id");
  await rows.first().locator("[data-move='down']").click();
  await expect(rows.nth(1)).toHaveAttribute("data-order-id", first!);
  await rows.last().locator("[data-remove]").click();
  await edit.getByRole("checkbox", { name: "プロフィールに載せる" }).check();
  await edit.getByRole("button", { name: "閉じる" }).click();
  await expect(page.locator("[data-entries] .card")).toHaveCount(2);
  await expect(page.locator("[data-unlisted-mark]")).toHaveCount(0);

  // ログインしていない人が、プロフィールからたどって読む。操作は出ない。
  const visitor = await (await browser.newContext()).newPage();
  try {
    await visitor.goto(new URL(OWN, url).href);
    await visitor.goto(new URL(`${OWN}/collections`, url).href);
    await visitor.locator("[data-folder-title]", { hasText: title }).click();
    await expect(visitor).toHaveURL(url);
    await expect(
      visitor.locator("[data-edit-open], dialog.app-dialog")
    ).toHaveCount(0);
    const order = await titles(visitor);
    await visitor.locator(".card[aria-haspopup]").first().click();
    const readme = visitor.locator("[data-focus-readme] h3").first();
    await expect(readme).toHaveText(`${order[0]}の描き方`);
    await visitor.locator("[data-focus-next]").first().click();
    await expect(readme).toHaveText(`${order[1]}の描き方`);
  } finally {
    await visitor.context().close();
  }

  // 消しても作品は残る。
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await edit.getByRole("button", { name: "削除" }).click();
  await answerConfirm(page, "削除");
  await expect(page).toHaveURL(new URL(`${OWN}/collections`, url).href);
  await expect(
    page.locator("[data-folder-title]", { hasText: title })
  ).toHaveCount(0);
  expect((await page.request.get(url)).status()).toBe(404);
  expect((await page.request.get(`${OWN}/${circle}`)).status()).toBe(200);
});

test("ほかの人には、作る入口も空のタブも出さない", async ({ page }) => {
  await page.goto("/@e2e-crowd");
  await expect(page.locator("main[data-own-tabs-ready='true']")).toBeAttached();
  await expect(page.locator("[data-collections-tab]")).toBeHidden();
  await page.goto("/@e2e-crowd/collections");
  await expect(page.locator("[data-new-collection]")).toHaveCount(0);
});

test("通報されたコレクションを運営が非表示にすると、持ち主にしか見えない (#1540)", async ({
  page,
  browser,
}) => {
  await openEditor(page);
  await login(page);
  const title = `宣伝のコレクション ${Date.now()}`;
  const made = await page.request.post("/api/collections", {
    headers: { Origin: WEB_ORIGIN },
    data: { title },
  });
  const { id } = (await made.json()) as { id: string };
  const path = `${OWN}/collections/${id}`;
  await page.goto(path);
  await expect(page.locator("[data-report-open]")).toHaveCount(0);

  const context = await memberContext(browser);
  try {
    const reader = await context.newPage();
    await openEditor(reader);
    await login(reader);
    await reader.goto(path);
    await reader
      .getByRole("button", { name: "このコレクションを通報" })
      .click();
    const dialog = reader.locator("#report-dialog");
    await expect(dialog.getByRole("heading")).toHaveText(
      "このコレクションを通報する"
    );
    await dialog.getByLabel("スパム・宣伝").check();
    await dialog.locator("#report-confirm").click();
    await expect(dialog.locator("#report-done")).toBeVisible();

    await page.goto("/admin/reports");
    const item = page.locator(`.report-item[data-collection-id='${id}']`);
    await expect(item).toContainText("スパム・宣伝 1");
    await item.getByRole("button", { name: "非表示にする" }).click();
    await expect(
      item.getByRole("button", { name: "表示に戻す" })
    ).toBeVisible();

    expect((await reader.goto(path))?.status()).toBe(404);
    await page.goto(path);
    await expect(page.locator("[data-moderation-note]")).toContainText(
      "自分だけに見えています"
    );

    await page.goto("/admin/reports");
    await item.getByRole("button", { name: "表示に戻す" }).click();
    await expect(item).toHaveCount(0);
    expect((await reader.goto(path))?.status()).toBe(200);
  } finally {
    await context.close();
  }
});
