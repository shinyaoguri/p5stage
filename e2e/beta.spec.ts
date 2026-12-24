/** Beta の初めての案内と、閉じた Beta での下書きの取り出し (#1236)。 */

import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { readZip } from "../apps/web/test/helpers/read-zip";
import { BETA_ORIGIN, PRODUCTION_ORIGIN, serveAsBeta } from "./beta-origin";
import { readDraftFile, typeIntoEditor } from "./helpers";

test("初めて開いたときだけ、本番と同じ作品を編集することを伝える", async ({
  page,
}) => {
  await serveAsBeta(page, { notice: true });
  await page.goto(`${BETA_ORIGIN}/explore?tab=new`);
  const notice = page.locator("#beta-notice");
  await expect(notice).toContainText("本番と同じ作品を編集します");
  await expect(notice).toContainText("不具合");
  await expect(
    notice.getByRole("link", { name: "本番で開く" })
  ).toHaveAttribute("href", `${PRODUCTION_ORIGIN}/explore?tab=new`);
  await notice.getByRole("button", { name: "Beta を使う" }).click();
  await expect(notice).toHaveCount(0);

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(notice).toHaveCount(0);
});

test("本番と手元では案内を出さない", async ({ page }) => {
  await page.goto("/explore");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("#beta-notice")).toHaveCount(0);
});

test("閉じた Beta の /edit で、残った下書きを ZIP で保存できる", async ({
  page,
}) => {
  const beta = await serveAsBeta(page);
  await page.goto(`${BETA_ORIGIN}/edit`);
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  await typeIntoEditor(page, "// beta-draft-marker");
  await expect.poll(() => readDraftFile(page)).toContain("beta-draft-marker");

  beta.close();
  await page.goto(`${BETA_ORIGIN}/edit?sketch=abc`);
  await expect(page.locator("#beta-closed-list li")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "本番で開く" })).toHaveAttribute(
    "href",
    `${PRODUCTION_ORIGIN}/edit?sketch=abc`
  );
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "下書きを手元に保存" }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toBe("p5stage-beta-drafts.zip");
  const zip = readZip(new Uint8Array(await readFile(await download.path())));
  const code = zip.find(({ name }) => name.endsWith("/sketch.js"));
  expect(new TextDecoder().decode(code?.data)).toContain("beta-draft-marker");
  // 保存しても下書きは消さない。
  await page.reload();
  await expect(page.locator("#beta-closed-list li")).toHaveCount(1);
});

test("下書きが無ければ、そのまま本番のエディタへ移る", async ({ page }) => {
  const beta = await serveAsBeta(page);
  beta.close();
  await page.goto(`${BETA_ORIGIN}/edit?sketch=abc`);
  await page.waitForURL(`${PRODUCTION_ORIGIN}/edit?sketch=abc`);
});
