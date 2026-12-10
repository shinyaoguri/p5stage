/**
 * スタジオページの名簿を授業の人数に耐える形に詰める (#578)。
 *
 * 確かめる約束:
 *
 * - 名簿は 1 人 1 行。13 人以上なら先頭の 10 人だけを出し、残りは「ほか N 人」に畳む
 *   (JS が無くても開ける `<details>`)。開くと参加した順のまま全員が出る
 * - 長い名前は名前の側だけを省略し、`@login` は切らない (ADR 0082 決定 3)。全文は title に
 * - 主催には名乗っていない人が分かる
 * - 立場を変えるボタン (主催にする など) は名簿に出さない (設定ページへ — ADR 0063 の追記)
 *
 * 40 人の所属はログインできる偽利用者では作れないので、種 (`e2e/seed.sql` の
 * `E2ERosterClass01`) に置いてある。主催はログインする人。
 */

import { expect, test } from "@playwright/test";

import { login, openEditor } from "./helpers";
import { createStudioAsHost } from "./studio-helpers";

const CLASS_STUDIO = "/studios/E2ERosterClass01";

test("40 人の名簿は 10 人と「ほか 30 人」に畳まれ、開くと参加した順に全員が出る", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  await page.goto(CLASS_STUDIO);

  const members = page.locator("#studio-members");
  await expect(members.locator(".count")).toHaveText("40");
  const rows = members.locator("[data-roster-row]");
  const more = members.locator("details[data-roster-more]");
  await expect(more.locator("summary")).toHaveText("ほか 30 人");
  // 畳んだままでは先頭の 10 人だけが見える。
  await expect(rows.filter({ visible: true })).toHaveCount(10);
  await expect(rows.first()).toContainText("@e2e-student-01");
  await expect(rows.nth(9)).toContainText("@e2e-student-10");

  await more.locator("summary").click();
  await expect(rows.filter({ visible: true })).toHaveCount(40);
  await expect(rows.nth(10)).toContainText("@e2e-student-11");
  await expect(rows.last()).toContainText("@e2e-student-40");

  // 長い名前は名前の側だけを省略する。@login は切らない。全文は title に。
  const long = rows.filter({ hasText: "@e2e-student-02" });
  await expect(long.locator("a")).toHaveAttribute(
    "title",
    /^とても長い名前を名乗った学生 .* @e2e-student-02$/
  );
  const loginFits = await long
    .locator("[data-roster-login]")
    .evaluate((element) => element.scrollWidth <= element.clientWidth);
  expect(loginFits).toBe(true);
  const nameClipped = await long
    .locator("[data-roster-name]")
    .evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(nameClipped).toBe(true);

  // 1 人 1 行 (名前が長くても折り返さない)。
  const heights = await rows.evaluateAll((elements) =>
    elements
      .slice(0, 10)
      .map((element) => element.getBoundingClientRect().height)
  );
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(2);

  // 主催には名乗っていない人が分かる (4 の倍数の人)。
  await expect(
    rows.filter({ hasText: "@e2e-student-04" }).locator("[data-unnamed]")
  ).toHaveText("名乗っていません");
  await expect(
    rows.filter({ hasText: "@e2e-student-03" }).locator("[data-unnamed]")
  ).toHaveCount(0);

  // 立場を変えるボタンは名簿に出さない (設定ページの「主催」「メンバー」の欄へ)。
  await expect(
    page.locator("[data-studio-roster] [data-host-change]")
  ).toHaveCount(0);
});

test("人数の少ないスタジオの名簿は畳まない", async ({ page }) => {
  await createStudioAsHost(page, { title: `E2E 少ない名簿 ${Date.now()}` });
  await expect(page.locator("#studio-hosts [data-roster-row]")).toHaveCount(1);
  await expect(page.locator("[data-roster-more]")).toHaveCount(0);
});
