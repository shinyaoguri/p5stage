/**
 * 作品に重ねた文字の色が、下に見えている作品の明るさに合う (#1276 / ADR 1276)。
 */

import { expect, test, type Page } from "@playwright/test";
import {
  expectGeneration,
  openEditor,
  openSettings,
  replaceEditorContent,
  settingControl,
} from "./helpers";

/** 左の 3 割が黒、残りが白。 */
const HALVES = `function setup(){createCanvas(windowWidth,windowHeight);background(255);noStroke();fill(0);rect(0,0,width*0.3,height)}`;
const LONG_COMMENT = `// ${"abcdefghij".repeat(6)}`;

async function run(page: Page, code: string) {
  await openEditor(page);
  await replaceEditorContent(
    page,
    `${code}\n${LONG_COMMENT}\nconsole.log("ink")`
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

/** その文字列を含む行の、塗り方ごとの文字と画面での範囲。 */
const inks = (page: Page, needle: string) =>
  page.evaluate((text) => {
    const found: { style: number; left: number; right: number }[] = [];
    for (const [name, highlight] of CSS.highlights) {
      for (const range of highlight) {
        const node = range.startContainer as Text;
        if (!node.parentElement?.closest(".view-line, .sketch-file")) continue;
        const line = node.data.slice(range.startOffset, range.endOffset);
        if (!node.data.includes(text) || line.trim() === "") continue;
        const live = document.createRange();
        live.setStart(node, range.startOffset);
        live.setEnd(node, range.endOffset);
        const box = live.getBoundingClientRect();
        found.push({
          style: Number(name.split("-")[1]),
          left: box.left / innerWidth,
          right: box.right / innerWidth,
        });
      }
    }
    // Monaco は長い並びを要素に分けるので、同じ塗り方の続きはまとめる。
    return found
      .sort((a, b) => a.left - b.left)
      .reduce<typeof found>((runs, next) => {
        const last = runs.at(-1);
        if (last?.style === next.style) last.right = next.right;
        else runs.push(next);
        return runs;
      }, []);
  }, needle);

test("1 行の途中でも、黒の上は明るく白の上は暗くする", async ({ page }) => {
  await run(page, HALVES);
  // 境目の字がどのマスに入るかで、縁の付いた並びは 1 つか 2 つになる。
  await expect
    .poll(async () =>
      (await inks(page, "abcdefghij")).map((ink) => ink.style).join("")
    )
    .toMatch(/^01?3?2$/);
  const runs = await inks(page, "abcdefghij");
  // 境目は 3 割のところ。明るさのマス (1/160) と 1 字の幅の分だけずれる。
  const lastLight = runs.findLast((ink) => ink.style < 2)!;
  expect(Math.abs(lastLight.right - 0.3)).toBeLessThan(0.02);
  // ぼかしは無く、縁は境目だけ。
  await expect(page.locator("#editor .view-lines")).toHaveCSS(
    "text-shadow",
    "none"
  );
  // ログとカーソルも、下の作品に合わせる。
  await expect(page.locator("#console .console-line").last()).toHaveAttribute(
    "data-ink",
    "dark"
  );
  await expect(page.locator("#editor .cursor").first()).toHaveAttribute(
    "data-ink",
    "light"
  );
  // 右端の作品名は、色そのものも暗い側になる。
  await page.locator("#inspect-close").click();
  await expect(page.locator("#project-details")).toHaveCSS(
    "color",
    "rgb(11, 11, 12)"
  );
});

test("作品が明るくなったら、書いていなくても替わる", async ({ page }) => {
  await run(
    page,
    `function setup(){createCanvas(windowWidth,windowHeight);background(0)}
addEventListener("message",e=>{if(e.data==="white")background(255)})`
  );
  await expect
    .poll(async () => (await inks(page, "abcdefghij")).map((ink) => ink.style))
    .toEqual([0]);
  await page
    .frames()
    .find((frame) => frame.url() === "about:srcdoc")!
    .evaluate(() => window.postMessage("white", "*"));
  await expect
    .poll(async () => (await inks(page, "abcdefghij")).map((ink) => ink.style))
    .toEqual([2]);
});

test("明るさを読めない作品では、元の色に縁を付ける", async ({ page }) => {
  // 許可の無い別のオリジンの画像を描くと、canvas は読めなくなる。
  await page.route("https://taint.example/dot.png", (route) =>
    route.fulfill({
      path: "e2e/fixtures/dot.png",
      headers: { "content-type": "image/png" },
    })
  );
  await run(
    page,
    `function setup(){createCanvas(windowWidth,windowHeight);background(255);
const i=new Image();i.onload=()=>drawingContext.drawImage(i,0,0,99,99);i.src="https://taint.example/dot.png"}`
  );
  await expect
    .poll(async () => (await inks(page, "abcdefghij")).map((ink) => ink.style))
    .toEqual([1]);
});

test("設定で切ると、元の配色に戻る。並べた表示ではコードを合わせない", async ({
  page,
}) => {
  await run(page, HALVES);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-art-ink");
  await expect(page.locator("#home-link")).toHaveAttribute("data-ink", "light");
  await expect(page.locator("#account-menu-toggle")).toHaveAttribute(
    "data-ink",
    "dark"
  );
  // 並べると、作品に載る操作だけが作品に合う。
  await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  await expect.poll(() => inks(page, "abcdefghij")).toEqual([]);
  await expect(page.locator("#home-link")).not.toHaveAttribute("data-ink");
  await expect(page.locator("#account-menu-toggle")).toHaveAttribute(
    "data-ink",
    "dark"
  );
  await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  await expect.poll(() => inks(page, "abcdefghij")).not.toEqual([]);
  await openSettings(page);
  await (await settingControl(page, "adaptTextColor")).uncheck();
  await expect(root).not.toHaveAttribute("data-art-ink");
  expect(await inks(page, "abcdefghij")).toEqual([]);
  await expect(
    page.locator("#console .console-line").last()
  ).not.toHaveAttribute("data-ink");
});
