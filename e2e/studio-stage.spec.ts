/**
 * コレクションに指定するステージ (#1432 / ADR 1432)。
 *
 * - 主催がコレクションにステージを指定すると、コレクションのページにステージの名前が出て、
 *   ステージのページへ行ける。外すと消える
 * - 限定公開のステージは、所属していない人には出ない。公開にすると出る
 * - ステージのページから募集を作ると、公開のスタジオの回だけがステージのページに出る (#1111)
 * - 上演の案内は、予定・中止・上演したのどれでも同じ URL で見え、映した作品がログインしていない
 *   人にも分かる (#1451)
 */

import { expect, test, type Page } from "@playwright/test";

import { createStage, createWork } from "./cast-stage";
import { login } from "./helpers";
import { WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  addCollection,
  callApi,
  collection,
  createStudioAsHost,
  collectionMenu,
  openCollectionEdit,
} from "./studio-helpers";

/** 限定公開で作ったステージを公開にする。 */
async function openStage(page: Page, id: string, name: string): Promise<void> {
  const opened = await page.request.put(`${WEB_ORIGIN}/api/stages/${id}`, {
    headers: { Origin: WEB_ORIGIN },
    data: { name, visibility: "public", scene: exhibition, revision: 1 },
  });
  expect(opened.status()).toBe(200);
}

test("コレクションにステージを指定し、限定公開なら外の人には出さない", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E ステージ ${Date.now()}`,
  });
  await callApi(page, "PATCH", `/api/studios/${id}`, {
    visibility: "unlisted",
    joinPolicy: "invite",
  });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "壁の回",
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  const line = collection(page, "壁の回").locator("[data-collection-stage]");
  await expect(line.getByRole("link", { name: "教室の壁" })).toHaveAttribute(
    "href",
    `/stages/${stage}`
  );

  const outsiderContext = await browser.newContext();
  try {
    const outsider = await outsiderContext.newPage();
    await outsider.goto(page.url());
    await expect(collection(outsider, "壁の回")).toBeVisible();
    expect(await outsider.content()).not.toContain(stage);
    expect(await outsider.content()).not.toContain("教室の壁");

    await openStage(page, stage, "教室の壁");
    await outsider.reload();
    await expect(
      collection(outsider, "壁の回").getByRole("link", { name: "教室の壁" })
    ).toBeVisible();
  } finally {
    await outsiderContext.close();
  }

  // 無いステージは断り、今の指定を保つ。空にすると外れる。
  const edit = await openCollectionEdit(collection(page, "壁の回"));
  const field = edit.getByLabel(/^映すステージ/);
  await expect(field).toHaveValue(`${WEB_ORIGIN}/stages/${stage}`);
  await field.fill(`${WEB_ORIGIN}/stages/00000000-0000-4000-8000-000000000000`);
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit.locator("[data-form-status]")).toHaveText(
    "ステージが見つかりません"
  );
  await field.fill("");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(line).toHaveCount(0);
});

test("ステージのページから募集を作り、ログインしていない人が見つけられる (#1111)", async ({
  page,
  browser,
}) => {
  test.slow();
  await page.goto("/edit");
  await login(page);
  const stage = await createStage(page, "小さな城", exhibition);
  await openStage(page, stage, "小さな城");
  await page.goto(`/stages/${stage}`);
  const calls = page.locator("[data-stage-calls]");
  await expect(calls).toContainText("今はありません");
  await page.getByRole("link", { name: "このステージで募集する" }).click();
  await expect(page.locator("[data-for-stage]")).toContainText("「小さな城」");
  const form = page.locator("#studio-create-form");
  await form.getByLabel("タイトル").fill(`城の夜 ${Date.now()}`);
  await form.getByRole("button").last().click();

  // 作ったスタジオで、ステージの入った欄が開く。
  const create = page.locator("#collection-create");
  await expect(create).toBeVisible();
  await expect(create.getByLabel(/^映すステージ/)).toHaveValue(
    `${WEB_ORIGIN}/stages/${stage}`
  );
  const studio = new URL(page.url()).pathname.split("/").pop()!;
  await create.getByLabel(/^タイトル/).fill("壁に映す作品");
  await create.getByRole("button", { name: "足す" }).click();
  await expect(page.locator("#collection-title")).toHaveText("壁に映す作品");

  const context = await browser.newContext();
  try {
    const visitor = await context.newPage();
    const found = visitor.locator("[data-stage-calls]");
    await visitor.goto(`/stages/${stage}`);
    // 所属者だけのスタジオの回は出ない。
    await expect(found).toContainText("今はありません");
    expect(await visitor.content()).not.toContain("壁に映す作品");
    await expect(
      visitor.getByRole("link", { name: "このステージで募集する" })
    ).toHaveCount(0);

    await callApi(page, "PATCH", `/api/studios/${studio}`, {
      visibility: "public",
      joinPolicy: "open",
    });
    await visitor.reload();
    await expect(found).toContainText("受付中");
    await expect(found).toContainText("誰でも参加できます");
    await found.getByRole("link", { name: "壁に映す作品" }).click();
    const rule = visitor.locator("[data-stage-rule]");
    await expect(rule).toContainText("公開中だけです");
    await expect(rule).toContainText("スタジオに参加します");
  } finally {
    await context.close();
  }
});

test("上演の案内を書き、終わった後に映した作品を残す (#1451)", async ({
  page,
  browser,
}) => {
  test.slow();
  const studio = await createStudioAsHost(page, {
    title: `E2E 上演の案内 ${Date.now()}`,
  });
  const stage = await createStage(page, "小さな城", exhibition);
  await openStage(page, stage, "小さな城");
  await addCollection(page, {
    title: "城の夜",
    stage: `${WEB_ORIGIN}/stages/${stage}`,
    deadline: "2026-01-01T00:00",
    closeAtDeadline: true,
  });
  const url = page.url();
  const path = new URL(url).pathname;
  for (const title of ["灯り", "波"]) {
    const sketch = await createWork(
      page,
      title,
      "public",
      "function setup(){ background(255,0,0); }"
    );
    await callApi(page, "POST", `/api${path}/entries`, { sketch });
  }
  await page.goto(url);

  const dialog = page.locator("dialog[data-show-dialog]");
  const open = () => collectionMenu(collection(page, "城の夜"), "上演の案内");
  await open();
  await expect(dialog).toContainText("今は所属者しか開けません");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog.locator("[data-form-status]")).toContainText(
    "始まりを入れて"
  );
  await dialog.getByLabel(/^会場/).fill("城の広場");
  await dialog.getByLabel("始まり").fill("2026-02-01T18:00");
  await expect(dialog.getByLabel(/灯り/)).toBeHidden();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(page.locator("[data-show]")).toContainText("城の広場");
  await callApi(page, "PATCH", `/api/studios/${studio}`, {
    visibility: "unlisted",
    joinPolicy: "invite",
  });

  const context = await browser.newContext();
  try {
    const visitor = await context.newPage();
    await visitor.goto(url);
    const show = visitor.locator("[data-show]");
    // 予定の日を過ぎても、上演したとは言わない。
    await expect(show).toContainText("まだ主催が書いていません");
    await expect(show).not.toContainText("灯り");
    // 募集が終わっても、作り始められる。応募先は引き継がない。
    await expect(
      visitor.getByRole("link", { name: "このステージで作る" })
    ).toHaveAttribute("href", `/edit?new&stage=${stage}`);

    await page.reload();
    await open();
    await expect(dialog.getByLabel("始まり")).toHaveValue("2026-02-01T18:00");
    await dialog.getByLabel("上演した").check();
    await dialog.getByLabel(/波/).uncheck();
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(page.locator("[data-show='held']")).toBeVisible();

    await visitor.reload();
    await expect(show).toContainText("上演しました");
    await expect(
      show.locator("[data-shown-works]").getByRole("link", { name: "灯り" })
    ).toHaveAttribute("href", /^\/@/);
    await expect(show).not.toContainText("波");
  } finally {
    await context.close();
  }
});
