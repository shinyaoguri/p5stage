/**
 * コレクションに指定するステージ (#1432 / ADR 1432)。
 *
 * - 主催がコレクションにステージを指定すると、コレクションのページにステージの名前が出て、
 *   ステージのページへ行ける。外すと消える
 * - 限定公開のステージは、所属していない人には出ない。公開にすると出る
 */

import { expect, test } from "@playwright/test";

import { createStage } from "./cast-stage";
import { WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  addCollection,
  callApi,
  collection,
  createStudioAsHost,
  openCollectionEdit,
} from "./studio-helpers";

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

    const opened = await page.request.put(`${WEB_ORIGIN}/api/stages/${stage}`, {
      headers: { Origin: WEB_ORIGIN },
      data: {
        name: "教室の壁",
        visibility: "public",
        scene: exhibition,
        revision: 1,
      },
    });
    expect(opened.status()).toBe(200);
    await outsider.reload();
    await expect(
      collection(outsider, "壁の回").locator("[data-collection-stage] a")
    ).toHaveText("教室の壁");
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
