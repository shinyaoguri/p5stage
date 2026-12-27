import { expect, test, type Page } from "@playwright/test";
import { consolePanel, openEditor, replaceEditorContent } from "./helpers";

/** エラーの場所と、その行への移動 (#1294)。 */

const LOCATION = ".console-pinned .console-error-location";
const mark = (page: Page) => page.locator("#editor .sketch-error-line");

/** `{` の直後で改行すると、流し込んだときに Monaco が `}` を補うので、後ろに `//` を置く。 */
async function run(page: Page, code: string) {
  await openEditor(page);
  await replaceEditorContent(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
}

const cases = [
  {
    name: "draw()",
    code: "function setup(){ //\ncreateCanvas(200,200)\n}\nfunction draw(){ //\n\ncircle(10,10,radiuss)\n}",
    line: 6,
    text: "ReferenceError: radiuss is not defined",
  },
  {
    name: "setup()",
    code: "function setup(){ //\ncreateCanvas(200,200)\nnull.x\n}",
    line: 3,
    text: /^TypeError: /,
  },
  {
    name: "構文エラー",
    code: "function setup(){ //\ncreateCanvas(200,200\n}",
    line: 2,
    text: /^SyntaxError: /,
  },
  {
    name: "イベントの関数",
    code: "\nsetTimeout(() => { //\nmissing()\n})",
    line: 3,
    text: "ReferenceError: missing is not defined",
  },
];

for (const { name, code, line, text } of cases) {
  test(`${name} のエラーを、原因の 1 文と場所で出す`, async ({ page }) => {
    await run(page, code);
    await expect(consolePanel(page).getByRole("status")).toHaveText(text);
    await expect(page.locator(LOCATION)).toHaveText(`sketch.js ${line} 行目`);
    await expect(consolePanel(page)).not.toContainText("Unhandled");
    await expect(consolePanel(page)).not.toContainText("http");
    await expect(mark(page)).toHaveCount(1);
  });
}

test("別のファイルの行へ、キーボードだけで移れる。全文も開ける", async ({
  page,
}) => {
  await run(
    page,
    "function setup(){createCanvas(200,200)}\n\nfunction draw(){ //\nmissing()\n}"
  );
  await expect(page.locator(LOCATION)).toHaveText("sketch.js 4 行目");
  await page.getByRole("tab", { name: "style.css" }).click();
  await expect(mark(page)).toHaveCount(0);

  const detail = consolePanel(page).getByRole("button", { name: "詳細" });
  await page.locator(LOCATION).focus();
  await page.keyboard.press("Tab");
  await expect(detail).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(consolePanel(page)).toContainText("p5.min.js");
  await page.keyboard.press("Enter");
  await expect(consolePanel(page)).not.toContainText("p5.min.js");

  await page.locator(LOCATION).focus();
  await page.keyboard.press("Enter");
  await expect(mark(page)).toHaveCount(1);
  await expect(page.locator("#editor .active-line-number")).toHaveText("4");
  // そのまま直し始められる。
  await page.keyboard.press("Home");
  await page.keyboard.type("// ");
  await expect(mark(page)).toHaveCount(0);
  await expect(page.locator("#editor .view-lines")).toContainText("// missing");
});

test("同じエラーが続いても、カーソルは動かず、直した行に印を付け直さない", async ({
  page,
}) => {
  await run(
    page,
    'setInterval(() => { //\nconsole.log("tick");\nmissing()\n}, 30)\n// end'
  );
  await expect(mark(page)).toHaveCount(1);
  await expect(page.locator("#editor .active-line-number")).toHaveText("5");
  // 上に行を足すと、印は同じ行に付いたまま動く。
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("// top\n");
  const top = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const marked = await top("#editor .sketch-error-line");
  const line = await page
    .locator("#editor .view-line", { hasText: "missing" })
    .evaluate((el) => Math.round(el.getBoundingClientRect().top));
  expect(marked).toBe(line);

  await page.locator("#editor .view-line", { hasText: "missing" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(";");
  await expect(mark(page)).toHaveCount(0);
  // エラーは届き続けている。
  const count = () =>
    page
      .locator(".console-panel-count")
      .textContent()
      .then((text) => Number(/\d+/.exec(text ?? "")?.[0]));
  const before = await count();
  await expect.poll(count).toBeGreaterThan(before + 4);
  await expect(mark(page)).toHaveCount(0);
  await expect(page.locator("#editor .active-line-number")).toHaveText("4");
});

test("index.html に直に書いたスクリプトは、文だけを出す", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("tab", { name: "index.html" }).click();
  await replaceEditorContent(page, "<script>\nmissing()\n</script>");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(consolePanel(page).getByRole("status")).toHaveText(
    "ReferenceError: missing is not defined"
  );
  await expect(page.locator(LOCATION)).toHaveCount(0);
  await expect(mark(page)).toHaveCount(0);
});
