/**
 * 公開したステージで作品を募り、選んで上演し、翌日に見た人が次の作品を作り始めるまで (#1108)。
 *
 * 1 つずつの画面は、それぞれの試験が見る (`studio-stage`・`stage-make`・`cast-collection`)。ここでは、
 * 前の画面で決めたことが次の画面に届き、案内のリンクだけで最後まで進めることを見る。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  createStage,
  createWork,
  paint,
  relayCastApi,
  saveWork,
  shownColor,
} from "./cast-stage";
import { login } from "./helpers";
import { WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  addCollection,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
  freshLogin,
  memberContext,
} from "./studio-helpers";

const PALETTE = [
  ["灯り", "255,0,0"],
  ["波", "0,255,0"],
  ["雪", "0,0,255"],
  ["花", "255,255,0"],
  ["月", "0,255,255"],
] as const;
const ENTRIES = 30;

const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 20_000 }).toBe(color);

test("応募 30 作から 5 作を選んで上演し、翌日に見た人が作り始められる (#1108)", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const studio = await createStudioAsHost(page, {
    title: `E2E 城の夜 ${Date.now()}`,
  });
  const stage = await createStage(page, "小さな城", exhibition);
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
  await addCollection(page, {
    title: "壁に映す作品",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  const call = page.url();
  const entries = `/api${new URL(call).pathname}/entries`;
  // 公開する前に試しに出した、限定公開の作品。
  const secret = await createWork(
    page,
    "下見",
    "unlisted",
    paint("rgb(9,9,9)")
  );
  expect(await callApi(page, "POST", entries, { sketch: secret })).toBe(200);
  await callApi(page, "PATCH", `/api/studios/${studio}`, {
    visibility: "public",
    joinPolicy: "open",
  });

  const makerContext = await memberContext(browser, freshLogin());
  const visitorContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    // 応募が 0 件でも、ステージのページから参加の仕方へ着く。
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/stages/${stage}`);
    await visitor
      .locator("[data-stage-calls]")
      .getByRole("link", { name: "壁に映す作品" })
      .click();
    const hidden = async () => {
      const html = await visitor.content();
      expect(html).not.toContain("下見");
      expect(html).not.toContain(secret);
    };
    await hidden();
    await expect(visitor.locator("[data-stage-rule]")).toContainText(
      "スタジオに参加します"
    );

    // 別の人が 30 作を出す。最後の 1 作は限定公開なので、主催は上演できない。
    const maker = await makerContext.newPage();
    await maker.goto("/edit");
    await login(maker);
    expect(
      await callApi(maker, "POST", `/api/studios/${studio}/join`, {})
    ).toBe(200);
    const works: string[] = [];
    for (let i = 0; i < ENTRIES; i += 1) {
      const [title, color] = PALETTE[i] ?? [`習作 ${i + 1}`, "128,128,128"];
      const work = await createWork(
        maker,
        title,
        i === ENTRIES - 1 ? "unlisted" : "public",
        paint(`rgb(${color})`)
      );
      expect(await callApi(maker, "POST", entries, { sketch: work })).toBe(200);
      works.push(work);
    }

    // 主催が 5 作を選ぶ。応募は残る。
    await page.reload();
    const order = page.locator("dialog[data-entry-order]");
    await collectionMenu(collection(page, "壁に映す作品"), "作品の並びと長さ");
    await order.getByLabel("Cast で映す作品を選ぶ").check();
    await order.getByRole("button", { name: "すべて外す" }).click();
    for (const [title] of PALETTE)
      await order.getByLabel(`「${title}」を映す`).check();
    await expect(order.locator("[data-program-count]")).toHaveText(
      `5 / ${ENTRIES + 1}`
    );
    const saved = page.waitForEvent("load");
    await order.getByRole("button", { name: "保存" }).click();
    await saved;
    await expect(page.locator("[data-entries] [data-tile]")).toHaveCount(
      ENTRIES + 1
    );

    // 出した後に作者が書き換えても、上演するのは出した版。
    await saveWork(maker, works[1]!, paint("rgb(255,0,255)"));
    await relayCastApi(page);
    await collection(page, "壁に映す作品")
      .getByRole("link", { name: "Cast で開く" })
      .click();
    const programs = page.locator('[data-part="programs"] li');
    await expect(programs).toHaveText(
      PALETTE.map(([title]) => new RegExp(`^${title}`))
    );
    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name: "順に映す" }).click();
    const output = await popup;
    for (const [index, [, color]] of PALETTE.entries()) {
      if (index > 0) await page.getByRole("button", { name: "次へ" }).click();
      await expectColor(output, color);
    }
    await page.locator('[data-control="end"]').click();

    // 終わったら、映した作品を残す。
    await page.goto(call);
    await collectionMenu(collection(page, "壁に映す作品"), "上演の案内");
    const show = page.locator("dialog[data-show-dialog]");
    await show.getByLabel(/^会場/).fill("城の広場");
    await show.getByLabel("始まり").fill("2026-02-01T18:00");
    await show.getByLabel("上演した").check();
    // 選んでいた 5 作に、初めから印が付いている。
    await expect(show.locator('input[type="checkbox"]:checked')).toHaveCount(5);
    await show.getByRole("button", { name: "保存" }).click();
    await expect(page.locator("[data-show='held']")).toBeVisible();

    // 翌日、会場で知ったステージの URL を、ログインせずにスマホで開く。
    await visitor.goto(`/stages/${stage}`);
    await visitor.getByRole("link", { name: "壁に映す作品" }).first().click();
    const shown = visitor.locator("[data-shown-works]");
    // 作品と作者のリンクが、5 組。
    await expect(shown.getByRole("link")).toHaveCount(10);
    await expect(shown.locator('a[href^="/@"]')).toHaveCount(10);
    await hidden();
    // 作品と作者をたどれる。
    await shown.getByRole("link", { name: "灯り" }).click();
    await expect(visitor).toHaveURL(new RegExp(`/@[^/]+/.*${works[0]}`));
    await visitor.goBack();
    // 同じステージで作り始められる。
    await visitor.getByRole("link", { name: "このステージで作る" }).click();
    await expect(visitor.locator("#stage-make-banner")).toContainText(
      "「小さな城」で映す作品"
    );
  } finally {
    await makerContext.close();
    await visitorContext.close();
  }
});
