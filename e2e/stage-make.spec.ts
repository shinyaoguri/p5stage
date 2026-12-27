/**
 * ステージの募集から作品を作り始める (#1110 / ADR 1110)。ログインしていない人が募集を見つけ、色を
 * 変えた作品を会場の模型で確かめ、参加してから、見ていた回に出すまで。
 */

import { expect, test, type Page } from "@playwright/test";

import { createStage, relayCastApi } from "./cast-stage";
import {
  completeLogin,
  login,
  openShareMenu,
  toasts,
  typeIntoEditor,
} from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  addCollection,
  callApi,
  collection,
  createStudioAsHost,
  freshLogin,
  gotoStudio,
  memberContext,
} from "./studio-helpers";

async function openSubmit(page: Page) {
  await openShareMenu(page);
  await page.locator("#studio-submit").click();
  return page.locator("#studio-submit-dialog");
}

test("募集から作り始め、会場の模型で確かめて、その回に出す", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const other = await createStudioAsHost(page, {
    title: `E2E 別の催し ${Date.now()}`,
  });
  await addCollection(page, { title: "別の回" });
  const created = await page.request.post(`${WEB_ORIGIN}/api/studios`, {
    headers: { Origin: WEB_ORIGIN },
    data: { title: `E2E 城の夜 ${Date.now()}` },
  });
  expect(created.status()).toBe(201);
  const studio = ((await created.json()) as { studio: { id: string } }).studio
    .id;
  await gotoStudio(page, studio);
  const stage = await createStage(page, "小さな城", exhibition);
  await addCollection(page, {
    title: "壁に映す作品",
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  const call = page.url();
  for (const id of [other, studio])
    await callApi(page, "PATCH", `/api/studios/${id}`, {
      visibility: "public",
      joinPolicy: "open",
    });

  const context = await memberContext(browser, freshLogin());
  try {
    const maker = await context.newPage();
    // 前に参加した別のスタジオにも、出せる回がある。
    await maker.goto("/edit");
    await login(maker);
    expect(await callApi(maker, "POST", `/api/studios/${other}/join`, {})).toBe(
      200
    );
    // ログアウトする。偽 GitHub で誰を通すかの cookie は残す。
    await context.clearCookies({ name: /^(?!fake_github_login$)/ });

    // 限定公開のステージは外の人に出ない。公開にすると、回のページから作り始められる。
    const start = collection(maker, "壁に映す作品").getByRole("link", {
      name: "このステージで作る",
    });
    await maker.goto(call);
    await expect(maker.locator("#collection-title")).toBeVisible();
    await expect(start).toHaveCount(0);
    const opened = await page.request.put(`${WEB_ORIGIN}/api/stages/${stage}`, {
      headers: { Origin: WEB_ORIGIN },
      data: {
        name: "小さな城",
        visibility: "public",
        scene: exhibition,
        revision: 1,
      },
    });
    expect(opened.status()).toBe(200);
    await maker.reload();
    await start.click();

    const banner = maker.locator("#stage-make-banner");
    await expect(banner).toContainText("「小さな城」で映す作品");
    await typeIntoEditor(
      maker,
      "function setup(){ createCanvas(windowWidth, windowHeight); background(255,0,0); }"
    );
    // ログインを挟んでも、書いた中身とステージが残る。
    await banner.getByRole("button", { name: "ステージに映して見る" }).click();
    await completeLogin(maker, () =>
      maker.locator("#login-consent .account-consent-proceed").click()
    );
    await expect(maker.locator("#logout:not([hidden])")).toBeAttached();
    await expect(banner).toBeVisible();
    await expect(maker.locator(".view-lines").first()).toContainText(
      /background\(\s*255,0,0\)/
    );

    const popup = maker.waitForEvent("popup");
    await banner.getByRole("button", { name: "ステージに映して見る" }).click();
    const cast = await popup;
    await cast.waitForURL((url) => url.origin === CAST_ORIGIN);
    const sketch = new URL(maker.url()).searchParams.get("sketch");
    expect(sketch).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(Object.fromEntries(new URL(cast.url()).searchParams)).toEqual({
      stage,
      work: sketch,
      simulate: "1",
    });
    await relayCastApi(cast);
    await cast.reload();
    await expect(cast.locator('[data-part="selected"]')).toBeVisible();
    await cast.getByRole("button", { name: "映す", exact: true }).click();
    await expect(cast.locator('[data-part="state"]')).toHaveText(
      "会場の模型に映しています"
    );
    await cast.close();

    // 参加するまでは、別の回を代わりに選ばず、募集のページを案内する。
    const dialog = await openSubmit(maker);
    await expect(dialog.locator("[data-call-missing]")).toContainText(
      "この募集には、まだ出せません"
    );
    await expect(dialog.locator("input[name='collection']")).toHaveCount(1);
    await expect(dialog.locator("input:checked")).toHaveCount(0);
    await expect(dialog.locator("#studio-submit-confirm")).toBeDisabled();
    await expect(
      dialog.getByRole("link", { name: "募集のページを開く" })
    ).toHaveAttribute("href", new URL(call).pathname);
    await dialog.getByRole("button", { name: "やめる" }).click();

    expect(
      await callApi(maker, "POST", `/api/studios/${studio}/join`, {})
    ).toBe(200);
    await openSubmit(maker);
    await expect(
      dialog.locator(".studio-submit-option:has(input:checked)")
    ).toContainText("壁に映す作品");
    await expect(dialog.locator("[data-staged-note]")).toContainText(
      "「小さな城」に映します"
    );
    await dialog.locator("#studio-submit-confirm").click();
    await expect(
      toasts(maker, "success").filter({ hasText: "「壁に映す作品」" })
    ).toContainText("提出済み");
  } finally {
    await context.close();
  }
});
