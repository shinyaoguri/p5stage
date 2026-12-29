/** 上演している人が選ぶと、ステージのページの「いま上演中」に出る (#1508 / ADR 1508)。 */

import { expect, test } from "@playwright/test";

import {
  createStage,
  createWork,
  openConsole,
  openPanel,
  paint,
  relayCastApi,
  selectWork,
  startInNewOutput,
} from "./cast-stage";
import { login } from "./helpers";
import { WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import { freshLogin, memberContext } from "./studio-helpers";

test("ほかの人の公開ステージでの上演を、選んだ間だけページに出し、持ち主が外せる (#1508)", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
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

  const context = await memberContext(browser, freshLogin());
  try {
    const cast = await context.newPage();
    await cast.goto("/edit");
    await login(cast);
    const first = await createWork(cast, "波", "public", paint("rgb(0,0,255)"));
    const hidden = await createWork(
      cast,
      "下見",
      "unlisted",
      paint("rgb(9,9,9)")
    );
    await relayCastApi(cast);
    await openConsole(cast, stage);
    await selectWork(cast, first);
    await startInNewOutput(cast);
    const toggle = cast.getByLabel("ステージのページに「いま上演中」と出す");
    const rows = page.locator("[data-performances] li");
    const reload = async () => {
      await page.goto(`/stages/${stage}`);
      return rows.count();
    };
    // 選ぶまでは、映していても出ない。
    await expect(toggle).not.toBeChecked();
    expect(await reload()).toBe(0);

    await toggle.check();
    await expect.poll(reload).toBe(1);
    await expect(rows.getByRole("link", { name: "波" })).toBeVisible();
    await expect(
      rows.getByRole("link", { name: "会場の模型で見る" })
    ).toHaveAttribute("href", new RegExp(`stage=${stage}.*work=${first}`));

    // 限定公開の作品に替えると、作品のことは出なくなる。
    await selectWork(cast, hidden);
    await cast.getByRole("button", { name: "差し替える" }).click();
    await expect
      .poll(async () => {
        await reload();
        return rows.getByRole("link").count();
      })
      .toBe(1);
    expect(await page.content()).not.toContain(hidden);
    await expect(rows).not.toContainText("下見");

    // 持ち主が外しても、上演は続く。
    await rows.getByRole("button", { name: "このページから外す" }).click();
    await expect(rows).toHaveCount(0);
    expect(await reload()).toBe(0);
    await expect(cast.locator('[data-part="state"]')).toHaveText(
      "映しています"
    );

    // 終えると、選んだことも戻る。
    await cast.locator('[data-control="end"]').click();
    await openPanel(cast, "works");
    await expect(toggle).not.toBeChecked();
  } finally {
    await context.close();
  }
});
