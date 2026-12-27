/** 整形とショートカットの一覧 (#1297)。一覧に載せたキーが、本当に効くことを見る。 */

import { expect, test, type Page } from "@playwright/test";
import {
  openEditor,
  openFile,
  openInspector,
  replaceEditorContent,
  addFile,
  expectGeneration,
} from "./helpers";

const code = (page: Page) =>
  page.locator("#editor .view-line").evaluateAll((lines) =>
    lines
      .map((line) => ({
        top: line.getBoundingClientRect().top,
        text: (line.textContent ?? "").replaceAll("\u00a0", " "),
      }))
      .sort((a, b) => a.top - b.top)
      .map((line) => line.text)
  );

/** 一覧に出ているキーを、Playwright の書き方で返す。この環境は mac ではない。 */
async function listed(page: Page): Promise<Record<string, string[]>> {
  const rows = await page
    .locator("#shortcuts kbd")
    .evaluateAll((keys) =>
      keys.map((key) => [
        (key as HTMLElement).dataset.shortcut ?? "",
        key.textContent ?? "",
      ])
    );
  return Object.fromEntries(
    rows.map(([id = "", label = ""]) => [
      id,
      label.split(" / ").map((chord) =>
        chord
          .replace("Ctrl", "Control")
          .replace("↑", "ArrowUp")
          .replace("↓", "ArrowDown")
          .replace(/\+([A-Z])$/, (_, key: string) => `+${key.toLowerCase()}`)
      ),
    ])
  );
}

test("整形はパネルから押せて、1 回の取り消しで戻り、カーソルは同じ所に残る", async ({
  page,
}) => {
  await openEditor(page);
  const source = "let   a=1;let b  =  2;circle(a,b,MARK)";
  await replaceEditorContent(page, source);
  // カーソルを MARK の手前に置く。
  for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowLeft");
  await openInspector(page, "view");
  await page.locator("#format-code").click();
  await expect
    .poll(() => code(page))
    .toEqual(["let a = 1; let b = 2; circle(a, b, MARK)"]);
  await page.keyboard.type("Z");
  await expect.poll(async () => (await code(page))[0]).toContain("ZMARK");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => code(page)).toEqual([source]);
});

test("HTML・CSS・JSON も整形でき、対応していないファイルでは押せない", async ({
  page,
}) => {
  await openEditor(page);
  await openInspector(page, "view");
  const format = page.locator("#format-code");
  for (const [file, text, formatted] of [
    ["index.html", "<main><p>a</p></main>", /^ +<p>a<\/p>$/],
    ["style.css", "a{color:red}", /^ +color: red$/],
    ["data.json", '{"a":1}', /^ +"a": 1$/],
  ] as const) {
    if (file === "data.json") await addFile(page, file);
    else await openFile(page, file);
    await expect(format).toHaveAttribute("aria-disabled", "false");
    await replaceEditorContent(page, text);
    await format.click();
    await expect
      .poll(async () => (await code(page)).some((line) => formatted.test(line)))
      .toBe(true);
  }
  await addFile(page, "note.txt");
  await expect(format).toHaveAttribute("aria-disabled", "true");
  await expect(format).toHaveAttribute("title", /整形できるのは/);
});

test("一覧はパネルの中で入れ替わり、キーボードだけで開いて戻れる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openEditor(page);
  await openInspector(page, "view");
  const panel = page.locator("#inspect-view");
  const fits = () =>
    panel.evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(await fits()).toBeLessThanOrEqual(0);
  await page.locator("#shortcuts-open").press("Enter");
  await expect(page.locator("#view-mode-controls")).toBeHidden();
  await expect(page.locator("#shortcuts dt")).toHaveCount(11);
  await expect(page.locator("#shortcuts-close")).toBeFocused();
  expect(await fits()).toBeLessThanOrEqual(0);
  await page.keyboard.press("Enter");
  await expect(page.locator("#view-mode-controls")).toBeVisible();
  await expect(page.locator("#shortcuts-open")).toBeFocused();
});

test("一覧に載せたキーは、すべて書いてあるとおりに効く", async ({ page }) => {
  await openEditor(page);
  await openInspector(page, "view");
  await page.locator("#shortcuts-open").click();
  const keys = await listed(page);
  const press = async (id: string, index = 0) => {
    await page.keyboard.press(keys[id]![index]!);
    delete keys[id];
  };

  await replaceEditorContent(page, "aa=1\nbb=2");
  await page.keyboard.press(keys.moveLine![0]!);
  await expect.poll(() => code(page)).toEqual(["bb=2", "aa=1"]);
  await press("moveLine", 1);
  await expect.poll(() => code(page)).toEqual(["aa=1", "bb=2"]);
  await press("copyLine");
  await expect.poll(() => code(page)).toEqual(["aa=1", "bb=2", "bb=2"]);
  await press("comment");
  await expect.poll(() => code(page)).toEqual(["aa=1", "bb=2", "// bb=2"]);
  await press("format");
  await expect.poll(() => code(page)).toEqual(["aa = 1", "bb = 2", "// bb=2"]);

  // 1 回目で語を選び、2 回目で次の同じ語も選ぶ。
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press(keys.nextMatch![0]!);
  await press("nextMatch");
  await page.keyboard.type("cc");
  await expect.poll(() => code(page)).toEqual(["aa = 1", "cc = 2", "// cc=2"]);
  await page.keyboard.press("Escape");

  const find = page.locator(".find-widget");
  await press("find");
  await expect(find).toHaveClass(/visible/);
  await page.keyboard.press("Escape");
  await press("replace");
  await expect(find).toHaveClass(/replaceToggled/);
  await page.keyboard.press("Escape");

  await press("run");
  await expectGeneration(page, 2);
  const root = page.locator("html");
  await press("split");
  await expect(root).toHaveAttribute("data-layout", "split");
  await press("code");
  await expect(root).toHaveAttribute("data-interact", "true");
  // ログインしていないので、保存はログインを促す。
  await press("save");
  await expect(page.locator(".toast, dialog[open]").first()).toBeVisible();
  // 一覧に足したら、ここにも確かめる手順を足す。
  expect(Object.keys(keys)).toEqual([]);
});
