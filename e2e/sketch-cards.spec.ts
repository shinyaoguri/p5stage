/**
 * 作品ページの版と反応の札を、手を動かした時だけ出す (#505 / ADR 0079 決定 4)。
 *
 * ここでしか確かめられないのは、作品 (別オリジンの実行 iframe) の上の動き・タップが
 * ランナーの知らせ (`activity`) を通って本体の札を出すことと、消さない間 (乗っている・
 * キーボードで操作している・掴んでいる) が実際の入力で効くこと。時間の判断そのものは
 * 単体テスト (apps/web/test/sketch-cards.test.ts) が見る。
 *
 * 作品はテストの中でエディタから 2 回保存して作る (版のシークバーが出るように —
 * 種の作品では出ないことがある。`revision-scrub.spec.ts` の注意)。
 */

import { expect, test, type Browser, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
  wakeSketchCards,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 札が消えるまで (`CARDS_IDLE_MS` = 3 秒) に、読み込みと CI の揺れの分を足した上限。 */
const HIDE_TIMEOUT_MS = 8_000;
/** 「消えない」を確かめるために待つ長さ。消すまでの時間より長く待つ。 */
const LONGER_THAN_IDLE_MS = 4_000;

function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(windowWidth,windowHeight); background(40); noLoop(); createDiv('${marker}'); }`;
}

async function sketchWithHistory(browser: Browser): Promise<string> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const page = await context.newPage();
    await openEditor(page);
    await login(page);
    await typeIntoEditor(page, sketchCode("CARDS_V1"));
    const id = await saveNewSketch(page, "札の出し入れの作品", "public");
    await typeIntoEditor(page, sketchCode("CARDS_V2"));
    await saveAgain(page);
    // 作者以外には、区切りが付くまで 2 つ目の版が見えず、シークバーが出ない (#679)。
    await waitForSeal(page, id);
    return id;
  } finally {
    await context.close();
  }
}

function sketchPage(page: Page) {
  return page.locator(".sketch-page");
}

function scrub(page: Page) {
  return page.locator("#sketch-scrub");
}

async function openSketch(page: Page, id: string): Promise<void> {
  await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
  await expect(page.locator("#stage iframe")).toBeVisible();
  await expect(scrub(page)).toBeVisible();
}

async function waitHidden(page: Page): Promise<void> {
  await expect(sketchPage(page)).toHaveAttribute("data-cards", "hidden", {
    timeout: HIDE_TIMEOUT_MS,
  });
}

/** 実行面 (作品) の真ん中。ここは実行 iframe で、本体の文書ではない。 */
async function stageCenter(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator("#stage").boundingBox();
  if (box === null) throw new Error("実行面が見えていません");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe("作品ページの札の出し入れ (#505)", () => {
  let id = "";

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(90_000);
    id = await sketchWithHistory(browser);
  });

  test("開いた直後は出ていて、触らなければ消える。消えた札は見えず押せない", async ({
    page,
  }) => {
    await openSketch(page, id);
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");

    await waitHidden(page);
    await expect(scrub(page)).toHaveCSS("opacity", "0");
    await expect(page.locator(".sketch-scrub-range")).toHaveCSS(
      "pointer-events",
      "none"
    );
    // 左上の札 (過去の版など) と帯は出し入れしない。
    await expect(page.locator(".sketch-bar")).toHaveCSS("opacity", "1");
  });

  test("帯の上で動かすとその場で出て、作品の上で動かすとランナーの知らせで出る", async ({
    page,
  }) => {
    await openSketch(page, id);
    await waitHidden(page);

    // 帯は本体の文書。
    await wakeSketchCards(page);
    await expect(scrub(page)).toHaveCSS("opacity", "1");
    await waitHidden(page);

    // 作品の上の動きは本体の文書に届かない。届くのはランナーの `activity` だけ。
    const center = await stageCenter(page);
    const target = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? null,
      center
    );
    expect(target).toBe("IFRAME");
    await page.mouse.move(center.x, center.y);
    await page.mouse.move(center.x + 40, center.y + 20, { steps: 5 });
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");

    // 止めるとまた消える。
    await waitHidden(page);
  });

  test("札に乗っている間・キーボードで操作している間・つまみを掴んでいる間は消さない", async ({
    page,
  }) => {
    await openSketch(page, id);

    // 乗っている間。
    await wakeSketchCards(page);
    await scrub(page).hover({ position: { x: 8, y: 8 } });
    await page.waitForTimeout(LONGER_THAN_IDLE_MS);
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");
    // 作品の上へ離れて止めると消える。
    const center = await stageCenter(page);
    await page.mouse.move(center.x, center.y);
    await waitHidden(page);

    // 掴んでいる間 (押したまま止めている)。
    await wakeSketchCards(page);
    const range = await page.locator(".sketch-scrub-range").boundingBox();
    if (range === null) throw new Error("シークバーが見えていません");
    const y = range.y + range.height / 2;
    await page.mouse.move(range.x + range.width - 4, y);
    await page.mouse.down();
    await page.mouse.move(range.x + range.width / 2, y, { steps: 4 });
    await page.waitForTimeout(LONGER_THAN_IDLE_MS);
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");
    await page.mouse.up();
    // 上と同じ点へ一度に戻すと、作品からは「止まったポインタに合成された動き」と見分けが
    // 付かない (preview は別のプロセスなので、作品の文書には出入りが届かない — #527)。
    // 人の手と同じく、途中を通って作品の上の別の点へ動かす。
    await page.mouse.move(center.x + 30, center.y + 20, { steps: 4 });
    await waitHidden(page);
  });

  test("キーボードで消えた札に入ると出て、操作している間は消えない", async ({
    page,
  }) => {
    await openSketch(page, id);
    await waitHidden(page);

    await page.locator(".sketch-scrub-range").focus();
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");
    await page.keyboard.press("End");
    await page.waitForTimeout(LONGER_THAN_IDLE_MS);
    await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");
  });

  test("タッチ端末では作品を 1 回タップすると出る", async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await context.newPage();
      await openSketch(page, id);
      await waitHidden(page);

      const center = await stageCenter(page);
      await page.touchscreen.tap(center.x, center.y);
      await expect(sketchPage(page)).toHaveAttribute("data-cards", "shown");
      await expect(scrub(page)).toHaveCSS("opacity", "1");

      // 札をタップしても、タップした所に残る `:hover` で出たままにはならない。
      const box = await scrub(page).boundingBox();
      if (box === null) throw new Error("シークバーが見えていません");
      await page.touchscreen.tap(box.x + 8, box.y + 8);
      await waitHidden(page);
    } finally {
      await context.close();
    }
  });

  test("動きを減らす設定では、出し入れの動きを省く", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openSketch(page, id);
    await expect(scrub(page)).toHaveCSS("transition-duration", "0s");
  });
});
