/**
 * コレクションの教材を、解説を読みながら書き換えて同じ回に出す (#1425 / ADR 1425)。
 *
 * 確かめる約束:
 *
 * - 「書き換えてみる」で、左に元の作品の解説、右にその作品を開いたエディタが並ぶ。作品とコードは
 *   エディタと同じく重ねる・分ける・隠すを切り替えられる
 * - 保存するまで作品は作られない。書きかけは読み直しても、次の教材へ移って戻っても残る
 * - 初めて保存すると元の作品の派生になる。開いた回が選ばれた状態で出せる
 * - もう一度開くと、保存した作品の続きになる。元の作品からやり直すこともできる
 * - コードを伏せたピックには入口が無く、並びの API にも出ない
 */

import { expect, test, type Page } from "@playwright/test";

import {
  openEditor,
  openInspector,
  replaceEditorContent,
  saveButton,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import {
  addCollection,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  formsReady,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

const drawing = (shade: number) =>
  `function setup(){ createCanvas(80,80); background(${shade}); noLoop(); }`;

async function saveExplained(
  page: Page,
  title: string,
  shade: number,
  readme: string,
  visibility: "public" | "unlisted" = "public"
): Promise<string> {
  await openEditor(page);
  await typeIntoEditor(page, drawing(shade));
  await openInspector(page, "readme");
  await page.locator("#readme-start").click();
  await replaceEditorContent(page, readme);
  return saveNewSketch(page, title, visibility);
}

/** 自分の作品の ID と、派生の元。 */
function ownSketches(
  page: Page
): Promise<{ id: string; forkedFromSketchId: string | null }[]> {
  return page.evaluate(async () => {
    const response = await fetch("/api/sketches");
    return ((await response.json()) as { sketches: never[] }).sketches;
  });
}

const code = (page: Page) => page.locator("#editor .view-lines");

test("教材を読みながら書き換え、保存すると派生になり、同じ回に出せる", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E 教材を書き換える ${Date.now()}`,
  });
  const puzzle = await saveExplained(page, "出題", 9, "# 答え", "unlisted");
  const circle = await saveExplained(page, "円を描く", 11, "# 円の描き方");
  const grid = await saveExplained(page, "並べる", 22, "# 横に並べる");
  const ids = [circle, puzzle, grid];
  await gotoStudio(page, id);
  for (const sketchId of ids) await waitForSeal(page, sketchId);
  await addCollection(page, { title: "別の回" });
  await addCollection(page, { title: "第 1 回" });
  const cid =
    (await collection(page, "第 1 回").getAttribute("data-collection-id")) ??
    "";
  for (const sketch of ids) {
    expect(
      await callApi(
        page,
        "POST",
        `/api/studios/${id}/collections/${cid}/entries`,
        { sketch, hideCode: sketch === puzzle }
      )
    ).toBe(200);
  }
  const invite = await inviteUrl(page);

  const context = await memberContext(browser);
  try {
    const member = await context.newPage();
    await joinAsMember(member, id, invite);
    const before = (await ownSketches(member)).length;
    await gotoCollection(member, "第 1 回");
    await formsReady(member);

    // 伏せたピックには入口が無い。並びの API にも出ない。
    const edit = member.locator("[data-focus-edit]");
    await entry(member, "第 1 回", "出題").locator(".card").click();
    await expect(edit).toBeHidden();
    await member.keyboard.press("Escape");
    const listed = await member.evaluate(
      async (url) => (await fetch(url)).text(),
      `/api/studios/${id}/collections/${cid}/lesson`
    );
    expect(listed).toContain(circle);
    expect(listed).not.toContain(puzzle);

    await entry(member, "第 1 回", "円を描く").locator(".card").click();
    await edit.click();
    const lesson = member.locator("#lesson");
    await expect(lesson.locator("h2")).toHaveText("円の描き方");
    await expect(lesson.locator("#lesson-position")).toHaveText("1 / 2");
    await expect(code(member)).toContainText(/background\(\s*11\)/);

    // 左に解説、右にエディタ。重ねる・分けるは右側の中だけで替わる。
    const left = (await lesson.boundingBox())!;
    const stage = member.locator("#stage");
    const overlay = (await stage.boundingBox())!;
    expect(overlay.x).toBeCloseTo(left.x + left.width, 0);
    expect(overlay.x + overlay.width).toBeCloseTo(
      member.viewportSize()!.width,
      0
    );
    await member.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect
      .poll(async () => (await stage.boundingBox())!.width)
      .toBeCloseTo(overlay.width / 2, 0);

    // 書き換えて動かしても、作品は増えない。読み直しても残る。
    await typeIntoEditor(member, drawing(12));
    await member.keyboard.press("ControlOrMeta+Enter");
    await expect(saveButton(member)).toHaveAttribute(
      "data-save-status",
      "unsaved"
    );
    await lesson.locator("#lesson-next").click();
    await expect(lesson.locator("h2")).toHaveText("横に並べる");
    await expect(code(member)).toContainText(/background\(\s*22\)/);
    await lesson.locator("#lesson-previous").click();
    await expect(lesson.locator("h2")).toHaveText("円の描き方");
    await expect(code(member)).toContainText(/background\(\s*12\)/);
    expect(await ownSketches(member)).toHaveLength(before);

    // この回に出す。開いた回が選ばれている。保存から提出まで 1 つの操作で進む。
    await lesson.locator("#lesson-submit").click();
    const dialog = member.locator("#studio-submit-dialog");
    await expect(dialog.locator(`input[value="${cid}"]`)).toBeChecked();
    await dialog.locator("#studio-submit-confirm").click();
    await expect(dialog).toBeHidden();
    await expect(member).toHaveURL(/[?&]sketch=/);
    const made = new URL(member.url()).searchParams.get("sketch") ?? "";
    expect(
      (await ownSketches(member)).find((sketch) => sketch.id === made)
        ?.forkedFromSketchId
    ).toBe(circle);
    // 保存した後も、解説は左に残る。
    await member.reload();
    await expect(lesson.locator("h2")).toHaveText("円の描き方");
    await expect(code(member)).toContainText(/background\(\s*12\)/);

    // 出した作品は同じ回に並ぶ。もう一度教材を開くと、保存した作品の続きから。
    await gotoStudio(member, id);
    await gotoCollection(member, "第 1 回");
    await formsReady(member);
    await expect(
      member.locator(`[data-entries] li[data-tile="${made}"]`)
    ).toHaveCount(1);
    await member
      .locator(`[data-entries] li[data-tile="${circle}"] .card`)
      .click();
    await edit.click();
    await expect(member).toHaveURL(new RegExp(`sketch=${made}`));
    await expect(code(member)).toContainText(/background\(\s*12\)/);
    await lesson.locator("#lesson-restart").click();
    await expect(code(member)).toContainText(/background\(\s*11\)/);

    // 狭い画面では解説を全面に重ね、隠すと書ける。横にはあふれない。
    await member.setViewportSize({ width: 390, height: 760 });
    await expect(lesson).toBeVisible();
    expect((await lesson.boundingBox())!.width).toBe(390);
    await lesson.locator("#lesson-close").click();
    await expect(lesson).toBeHidden();
    await expect(code(member)).toBeVisible();
    await member.locator("#lesson-toggle").click();
    await expect(lesson).toBeVisible();
    expect(
      await member.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
    ).toBeLessThanOrEqual(0);
  } finally {
    await context.close();
  }
});
