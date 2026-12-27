/**
 * スケッチの解説 (#1403)。
 *
 * 確かめる約束:
 *
 * - 右のパネルの「解説」から 1 回で書き始められ、README.md として作品のファイルになる
 * - 書いたものは読む側の見た目ですぐに出る。変わっていない塊は作り直さない
 * - 作品ページでは帯の「解説」で、作品の横に開く。作品に重ならず、作品は残りの幅で動き続ける
 * - 版を戻すと、その版の解説に替わる。解説の無い版ではボタンごと消える
 * - 手を入れていない派生には「元の作品の解説」と添える
 * - JS が無くても読める
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  fileTab,
  openEditor,
  openFile,
  openInspector,
  replaceEditorContent,
  login,
  saveAgain,
  saveNewSketch,
  waitForSeal,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

test("「解説」のタブから書き始めると、読む側の見た目がすぐに出る", async ({
  page,
}) => {
  await openEditor(page);
  await page.locator("#project-name").fill("波の格子");
  await openInspector(page, "readme");
  const panel = page.locator("#inspect-readme");
  const body = page.locator("#readme-body");
  await panel.getByRole("button", { name: "解説を書く" }).click();

  // ファイルのタブに増えて開き、題が入っている。そのまま続きを打てる。
  await expect(fileTab(page, "README.md")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(panel.locator("h2")).toHaveText("波の格子");
  await page.keyboard.type("Move the mouse.");
  await expect(body.locator("p")).toHaveText("Move the mouse.");

  await replaceEditorContent(
    page,
    "# Waves\n\nFirst\n\n```js\ncircle(1, 2, 3);\n```\n\nLast"
  );
  await expect(panel.locator('[data-token="number"]')).toHaveCount(3);
  await expect(
    panel.getByRole("button", { name: "コードをコピー" })
  ).toHaveCount(1);

  // 末尾を書き足しても、上の塊は同じ要素のまま残る。
  const code = await panel.locator(".md-code").elementHandle();
  await page.keyboard.type(" words");
  await expect(body.locator("p").last()).toHaveText("Last words");
  expect(await code!.evaluate((element) => element.isConnected)).toBe(true);

  // ほかのファイルを開いている間は、書きに戻る入口が出る。
  await openFile(page, "sketch.js");
  await panel.getByRole("button", { name: "README.md を編集" }).click();
  await expect(fileTab(page, "README.md")).toHaveAttribute(
    "aria-selected",
    "true"
  );
});

const README = "# 波の格子\n\nマウスからの距離で決まる。\n";

/** 解説の無い版と、ある版を持つ公開作品を作る。 */
async function sketchWithReadme(page: Page): Promise<string> {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, "解説のある作品", "public");
  await openInspector(page, "readme");
  await page.locator("#readme-start").click();
  await replaceEditorContent(page, README);
  await saveAgain(page);
  await waitForSeal(page, id);
  return id;
}

test("作品ページの「解説」で、作品の横に解説が開く", async ({
  page,
  browser,
}) => {
  const id = await sketchWithReadme(page);
  const path = `/@${FAKE_VIEWER.login}/${id}`;
  await page.goto(path);

  const toggle = page.getByRole("button", { name: "解説" });
  const pane = page.locator("#sketch-readme");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(pane).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(pane.locator("h2").last()).toHaveText("波の格子");
  await expect(page.locator("#sketch-readme-origin")).toHaveCount(0);

  // 作品は解説の右から始まり、幅いっぱいに残る。
  const text = (await pane.boundingBox())!;
  const stage = (await page.locator("#stage").boundingBox())!;
  expect(stage.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
  expect(stage.x + stage.width).toBe(page.viewportSize()!.width);

  // 解説の無い版へ戻ると欄ごと消え、最新へ戻すと開いたまま戻る。
  await page.locator(".sketch-scrub-range").focus();
  await page.keyboard.press("Home");
  await expect(toggle).toBeHidden();
  await expect(pane).toBeHidden();
  await page.locator(".sketch-scrub-range").focus();
  await page.keyboard.press("End");
  await expect(pane).toBeVisible();
  await expect(pane).toContainText("マウスからの距離で決まる。");

  await toggle.click();
  await expect(pane).toBeHidden();

  // `#readme` なら開いて始まる。狭い画面では作品の下に出る。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("about:blank");
  await page.goto(`${path}#readme`);
  await expect(pane).toBeVisible();
  const below = (await pane.boundingBox())!;
  const above = (await page.locator("#stage").boundingBox())!;
  expect(above.y + above.height).toBeLessThanOrEqual(below.y + 1);
  expect(above.height).toBeGreaterThan(200);
  await expect(page.locator("#account-menu-toggle")).toBeInViewport({
    ratio: 1,
  });

  // 帯にボタンを足せない幅では、「表示」のメニューから開け閉めする。
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(toggle).toBeHidden();
  await page.locator("#view-menu-toggle").click();
  const item = page.locator("#view-menu-readme");
  await expect(item).toHaveAttribute("aria-pressed", "true");
  await item.click();
  await expect(pane).toBeHidden();
  await expect(page.locator("#account-menu-toggle")).toBeInViewport({
    ratio: 1,
  });

  const plain = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "ja-JP",
    javaScriptEnabled: false,
  });
  const reader = await plain.newPage();
  await reader.goto(path);
  await expect(reader.locator("#sketch-readme")).toBeVisible();
  await expect(reader.locator("#sketch-readme")).toContainText("波の格子");
  await plain.close();

  // 派生は解説も写す。書き換えるまでは、元の作品の文章だと分かる。
  const response = await page.request.post(`/api/sketches/${id}/fork`, {
    headers: { Origin: WEB_ORIGIN },
    data: {},
  });
  expect(response.ok()).toBe(true);
  const { sketch } = (await response.json()) as { sketch: { id: string } };
  await page.goto(`/@${FAKE_VIEWER.login}/${sketch.id}#readme`);
  await expect(page.locator("#sketch-readme-origin")).toHaveText(
    "元の作品の解説"
  );
});
