/**
 * スタジオの提出状況 (#1333 / ADR 1333)。40 人 × 15 回の種 (`e2e/seed.sql` の E2ESubmissions01)。
 *
 * - 主催はスタジオのページから開き、全員 × 全部の回の表を見られる。印からその人の進み具合へ移れる
 * - 同じ中身を CSV で取れる
 * - 主催でない人には、ページも CSV も無い
 */

import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { login, openEditor } from "./helpers";
import { memberContext } from "./studio-helpers";

const STUDIO = "/studios/E2ESubmissions01";
const CSV = "/api/studios/E2ESubmissions01/submissions?locale=ja";

test("主催は、誰がまだかを表と CSV で確かめられる", async ({
  page,
  browser,
}) => {
  await openEditor(page);
  await login(page);
  await page.goto(STUDIO);
  await page.locator("#studio-members .submissions-link").click();
  await expect(page).toHaveURL(new RegExp(`${STUDIO}/submissions$`));

  const rows = page.locator("[data-submissions] tbody tr");
  await expect(rows).toHaveCount(40);
  await expect(page.locator("[data-submissions] thead th")).toHaveCount(16);
  await expect(page.locator("tbody .mark")).toHaveCount(600);

  // 右下まで巻き取っても、名前と回の見出しは見えたまま。横にはみ出すのは表の中だけ。
  await page.setViewportSize({ width: 390, height: 700 });
  await rows.last().locator("td").last().scrollIntoViewIfNeeded();
  await expect(rows.last().getByRole("rowheader")).toBeInViewport();
  await expect(page.getByRole("columnheader").last()).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
  ).toBeLessThanOrEqual(0);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "CSV を保存" }).click(),
  ]);
  const lines = readFileSync(await download.path(), "utf8")
    .trimEnd()
    .split("\r\n");
  expect(lines).toHaveLength(601);

  // 印から、その回の進み具合のその人の欄へ移る。
  const first = rows.filter({ has: page.locator("a.mark") }).first();
  const student = (await first.getAttribute("data-login")) ?? "";
  await first.locator("a.mark").first().click();
  await expect(
    page.locator(`[data-progress-member="${student}"]:target`)
  ).toBeInViewport();

  const context = await memberContext(browser);
  try {
    const other = await context.newPage();
    await openEditor(other);
    await login(other);
    for (const path of [`${STUDIO}/submissions`, CSV])
      expect((await other.request.get(path)).status()).toBe(404);
  } finally {
    await context.close();
  }
});
