/** この版が知らない機能を使った作品とステージは、中身を出さない (#1237)。Beta を開放していれば案内する (#1604)。 */

import { expect, test } from "@playwright/test";

import { BETA_OPEN } from "../apps/web/src/lib/release/beta-open";
import { BETA_ORIGIN, expectBetaLink } from "./beta-origin";
import { login } from "./helpers";

/** 種の作品とステージ (e2e/seed.sql)。持ち主はログインする人。 */
const SKETCH = "E2ENeedsBeta0001";
const STAGE = "e2ee0000-0000-4000-8000-000000000001";

test("作品ページは中身を出さない", async ({ page }) => {
  await page.goto(`/s/${SKETCH}`);
  const notice = page.locator(".sketch-notice");
  await expect(notice).toContainText("Beta だけで開けます");
  await expectBetaLink(
    notice.getByRole("link", { name: "Beta で開く" }),
    BETA_ORIGIN + new URL(page.url()).pathname
  );
  await expect(page.locator("#stage")).toHaveCount(0);
  await expect(page.locator(".sketch-file")).toHaveCount(0);
});

test("エディタは作品を開かず、新しいスケッチとして始める", async ({ page }) => {
  await page.goto("/edit");
  await login(page);
  await page.goto(`/edit?sketch=${SKETCH}`);
  const dialog = page.getByRole("dialog", {
    name: "この作品は Beta で開けます",
  });
  if (BETA_OPEN) {
    await expect(
      dialog.getByRole("button", { name: "Beta で開く" })
    ).toBeVisible();
    await dialog.getByRole("button", { name: "新しいスケッチを書く" }).click();
  }
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
});

test("ステージは図と編集・複製を出さず、本人の退避だけを残す", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  await page.goto(`/stages/${STAGE}`);
  await expectBetaLink(
    page.getByRole("link", { name: "Beta で開く" }),
    `${BETA_ORIGIN}/stages/${STAGE}`
  );
  await expect(page.locator("[data-stage-diagram]")).toHaveCount(0);
  for (const name of ["編集する", "複製する", "Cast で開く"])
    await expect(page.getByRole("link", { name })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "模型の設定（JSON）" })
  ).toBeVisible();

  for (const path of [`/stages/${STAGE}/edit`, `/stages/new?from=${STAGE}`]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(409);
    await expectBetaLink(
      page.getByRole("link", { name: "Beta で開く" }),
      BETA_ORIGIN + path
    );
  }
});
