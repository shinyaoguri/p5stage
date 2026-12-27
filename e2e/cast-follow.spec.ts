/**
 * 手元の同期 (#1422 / ADR 0119 決定 7)。エディタで保存した変更が、自分の Cast の映像に届くこと。
 *
 * 誰に届くか・ライブの印や閲覧者数に触れないことは `apps/web/test/live-release.test.ts` が見る。
 * ここで見るのは、保存 → 同期チャネル → Cast の画面 → 出力窓の画素、が実際につながること。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  createWork,
  openConsole,
  paint,
  relayCastApi,
  selectWork,
  shownColor,
  shownColors,
  startInNewOutput,
} from "./cast-stage";
import { login } from "./helpers";
import { WEB_ORIGIN } from "./origins";

const RED = "255,0,0";
const GREEN = "0,255,0";
const BLUE = "0,0,255";
const BLACK = "0,0,0";

const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(color);
const state = (page: Page) => page.locator('[data-part="follow-state"]');

/** エディタの保存と同じ要求。編集の途中の版になり、作者以外には見せない。 */
async function save(page: Page, id: string, code: string): Promise<void> {
  const url = `${WEB_ORIGIN}/api/sketches/${id}/files`;
  const { gist } = (await (await page.request.get(url)).json()) as {
    gist: { revision: string };
  };
  const saved = await page.request.put(url, {
    headers: { Origin: WEB_ORIGIN },
    data: {
      baseRevision: gist.revision,
      files: {
        "index.html":
          '<!doctype html><html><body style="margin:0"><script src="sketch.js"></script></body></html>',
        "sketch.js": code,
      },
    },
  });
  expect(saved.status()).toBe(200);
}

async function perform(page: Page, code: string) {
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "書き換える", "unlisted", code);
  await relayCastApi(page);
  await openConsole(page);
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await expectColor(output, RED);
  // つながるまでの間の保存は、つながった時に届く。ここでは知らせで届く道を見る。
  await expect(state(page)).toBeHidden();
  return { id, output };
}

test("保存した変更が、選び直さずに映像に届く。切ると届かず、戻すと追いつく", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { id, output } = await perform(page, paint("rgb(255,0,0)"));

  await save(page, id, paint("rgb(0,255,0)"));
  await expectColor(output, GREEN);
  // 続けて書き換えても届く (ランナーの 2 枚の iframe を行き来する)。
  await save(page, id, paint("rgb(255,0,0)"));
  await expectColor(output, RED);

  // 暗転中の書き換えは、明けたときに最新になっている。
  await page.locator('[data-control="blackout"]').click();
  await expectColor(output, BLACK);
  await save(page, id, paint("rgb(0,0,255)"));
  await page.waitForTimeout(1_500);
  expect(await shownColor(output)).toBe(BLACK);
  await page.locator('[data-control="blackout"]').click();
  await expectColor(output, BLUE);

  const follow = page.getByLabel("編集を保存したら、映像も更新する");
  await follow.uncheck();
  await save(page, id, paint("rgb(0,255,0)"));
  await page.waitForTimeout(1_500);
  expect(await shownColor(output)).toBe(BLUE);
  await follow.check();
  await expectColor(output, GREEN);
});

test("止まらなくなる変更が届いても、直した変更で映像が戻る", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { id, output } = await perform(page, paint("rgb(255,0,0)"));
  await save(
    page,
    id,
    `${paint("rgb(0,255,0)")}\nsetTimeout(() => { for (;;) {} }, 1500);`
  );
  await expectColor(output, GREEN);
  await expect(page.locator('[data-part="warning"]')).toContainText(
    "作品が応えなくなりました",
    { timeout: 20_000 }
  );
  await save(page, id, paint("rgb(0,0,255)"));
  await expectColor(output, BLUE);
  await expect(page.locator('[data-part="warning"]')).toBeHidden();
});

test("エディタのタブが隠れると選んだ幕間が出力に出て、戻ると作品に戻る (#873)", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const { id, output } = await perform(page, paint("rgb(255,0,0)"));
  const cue = output.locator(".cast-cue:not([data-leaving])");
  const told = page.locator('[data-part="cue"]');
  const corners = () =>
    shownColors(output, [
      [0.02, 0.02],
      [0.98, 0.02],
    ]);

  const editor = await context.newPage();
  await editor.goto(`/edit?sketch=${id}`);
  // ヘッドレスのブラウザでは、裏のタブも見えていることになる。
  const setHidden = (hidden: boolean) =>
    editor.evaluate((value) => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => value,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

  // 選ぶまでは出さない。
  await setHidden(true);
  await page.waitForTimeout(1_000);
  await expect(cue).toHaveCount(0);

  await page.locator('[data-panel-toggle="output"]').click();
  const choice = page.getByLabel("幕間の演出");
  await expect(choice).toHaveValue("");
  await choice.selectOption({ label: "幕間" });
  await expect(cue).toHaveAttribute("data-cue", "iris");
  await expect(told).toContainText("エディタのタブが隠れている");
  // 作品が暗くなる (赤が 5% だけ残る)。会場には文字を出さない。
  await expect
    .poll(async () => Math.max(...(await corners()).map((c) => parseInt(c))))
    .toBeLessThan(20);
  await expect(output.locator("body")).toHaveText("");

  // 暗転は、演出より手前。
  await page.locator('[data-control="blackout"]').click();
  await expect.poll(corners).toEqual([BLACK, BLACK]);
  await expectColor(output, BLACK);
  await page.locator('[data-control="blackout"]').click();

  await setHidden(false);
  await expect(output.locator(".cast-cue")).toHaveCount(0);
  await expect(told).toBeHidden();
  await expectColor(output, RED);

  // エディタを見ていても試せる。作品を残す演出では、画面の中央は作品のまま。
  await choice.selectOption({ label: "残像" });
  await page.getByRole("button", { name: "試す" }).click();
  await expect(cue).toHaveAttribute("data-cue", "echo");
  await expectColor(output, RED);
  await page.getByRole("button", { name: "やめる" }).click();
  await expect(cue).toHaveCount(0);

  // 閉じたエディタは、隠れているとは数えない。
  await setHidden(true);
  await expect(cue).toHaveCount(1);
  await editor.close();
  await expect(cue).toHaveCount(0);
});

test("幕間の演出は、どれも動き、動きを減らす設定では止まる。選択はこのブラウザに残る (#873)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { output } = await perform(page, paint("rgb(255,0,0)"));
  await page.locator('[data-panel-toggle="output"]').click();
  const choice = page.getByLabel("幕間の演出");
  const cue = output.locator(".cast-cue:not([data-leaving])");
  // 絵は大きいので、失敗したときに丸ごと出ないよう、短い値にして比べる。
  const frame = () =>
    cue.evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas
        .getContext("2d")!
        .getImageData(0, 0, canvas.width, canvas.height);
      return data.reduce((sum, value) => (sum * 31 + value) % 1_000_003, 0);
    });
  /** 何も描いていない間は 0。 */
  const drawn = () => expect.poll(frame).toBeGreaterThan(0);
  await choice.selectOption("echo");
  await page.getByRole("button", { name: "試す" }).click();
  for (const name of ["echo", "orbit", "iris", "stars", "contours"]) {
    await choice.selectOption(name);
    await expect(cue).toHaveAttribute("data-cue", name);
    await drawn();
    const first = await frame();
    await expect.poll(async () => (await frame()) !== first).toBe(true);
  }
  await output.emulateMedia({ reducedMotion: "reduce" });
  await choice.selectOption("stars");
  await expect(cue).toHaveAttribute("data-cue", "stars");
  await drawn();
  const still = await frame();
  await output.waitForTimeout(500);
  expect(await frame()).toBe(still);

  await page.locator('[data-control="end"]').click();
  await openConsole(page);
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(choice).toHaveValue("stars");
});
