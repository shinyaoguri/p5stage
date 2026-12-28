/**
 * コレクションを Cast で順に映す (#1437 / ADR 1437)。コレクションのページから開き、出された版が
 * 決めた長さで替わり、手でも替えられること。映っているかは、出力窓に出ている画素で見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { rectQuad } from "../packages/shared/src/cast-geometry";
import { defaultCastMapping } from "../packages/shared/src/cast-mapping";
import {
  createStage,
  createWork,
  paint,
  relayCastApi,
  saveWork,
  shownColor,
  shownColors,
} from "./cast-stage";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  closeSaved,
  addCollection,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
} from "./studio-helpers";

const RED = "255,0,0";
const GREEN = "0,255,0";
const BLUE = "0,0,255";
const BLACK = "0,0,0";

const expectColor = (output: Page, color: string) =>
  expect.poll(() => shownColor(output), { timeout: 15_000 }).toBe(color);

/** 開いているコレクションに作品を出す。 */
async function enter(page: Page, sketch: string): Promise<void> {
  const path = new URL(page.url()).pathname.replace(/^\/ja/, "");
  expect(await callApi(page, "POST", `/api${path}/entries`, { sketch })).toBe(
    200
  );
}

test("コレクションから Cast を開き、出された版を順に映す", async ({ page }) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  const red = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
  const blue = await createWork(page, "青", "unlisted", paint("rgb(0,0,255)"));
  await addCollection(page, {
    title: "第 3 回",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const sketch of [red, blue]) await enter(page, sketch);

  // 出した後に保存しても、映すのは出した版。
  await saveWork(page, red, paint("rgb(0,255,0)"));

  await relayCastApi(page);
  await collection(page, "第 3 回")
    .getByRole("link", { name: "Cast で開く" })
    .click();
  await expect(page.locator("#cast-stage")).toContainText("教室の壁");
  const programs = page.locator('[data-part="programs"] li');
  await expect(programs).toHaveText([/^赤 · .*600 秒$/, /^青 · .*600 秒$/]);
  const position = page.locator('[data-part="position"]');
  await expect(position).toHaveText("–/2");
  await expect(page.getByRole("button", { name: "次へ" })).toBeDisabled();

  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "順に映す" }).click();
  const output = await popup;
  await expectColor(output, RED);
  await expect(position).toHaveText("1/2");
  await expect(programs.first()).toHaveAttribute("aria-current", "true");

  // キーは、操作画面でも出力窓でも効く。
  await page.locator("#cast-console").focus();
  await page.keyboard.press("ArrowRight");
  await expectColor(output, BLUE);
  await output.keyboard.press("ArrowLeft");
  await expectColor(output, RED);
  await output.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "順に映す" })).toBeVisible();

  // 演目から選んで映す。出された版のままで、緑にはならない。
  await programs.nth(1).getByRole("button").click();
  await page.locator('[data-control="start"]').click();
  await expectColor(output, BLUE);
  await page.getByRole("button", { name: "前へ" }).click();
  await expectColor(output, RED);
  expect(await shownColor(output)).not.toBe(GREEN);

  await page.locator('[data-control="end"]').click();
  await expect.poll(() => output.isClosed()).toBe(true);
  await expect(page.getByRole("button", { name: "次へ" })).toBeDisabled();
});

test("映している間に替わるのは、作品ごとの長さが過ぎたとき", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 5,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    const sketch = await createWork(page, title, "public", paint(color));
    await enter(page, sketch);
  }
  await relayCastApi(page);
  await collection(page, "展示")
    .getByRole("link", { name: "Cast で開く" })
    .click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "順に映す" }).click();
  const output = await popup;
  for (const color of [RED, BLUE, RED]) await expectColor(output, color);
});

test("作品ごとに選んだマッピングが、作品と一緒に替わる (#1439)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    await enter(page, await createWork(page, title, "public", paint(color)));
  }
  const canvas = { width: 1920, height: 1080 };
  const outputs = exhibition.projectors.map(({ width, height }) => ({
    width,
    height,
  }));
  const whole = defaultCastMapping(canvas, outputs);
  // 出力 1 の左半分にだけ映す形。先に保存し、開いたときに選ばれるほうを「全面」にする。
  const { width, height } = outputs[0]!;
  const half = {
    ...whole,
    outputs: whole.outputs.map((output, index) =>
      index > 0
        ? output
        : {
            ...output,
            faces: [
              {
                source: { x: 0, y: 0, ...canvas },
                quad: rectQuad({ x: 0, y: 0, width: width / 2, height }),
              },
            ],
          }
    ),
  };
  for (const [name, mapping] of [
    ["左半分", half],
    ["全面", whole],
  ] as const) {
    const saved = await page.request.post(
      `${WEB_ORIGIN}/api/cast/mappings?stage=${stage}`,
      {
        headers: { Origin: CAST_ORIGIN, "Sec-Fetch-Site": "same-site" },
        data: { name, stageVersion: 1, stageShapeVersion: 1, mapping },
      }
    );
    expect(saved.status()).toBe(201);
  }

  await relayCastApi(page);
  await collection(page, "展示")
    .getByRole("link", { name: "Cast で開く" })
    .click();
  await expect(page.locator('[data-map="save-list"] option')).toHaveCount(2);
  const programs = page.locator('[data-part="programs"] li');
  await programs.nth(1).getByRole("button").click();
  const chosen = page.locator('[data-control="work-mapping"]');
  await chosen.selectOption({ label: "左半分" });
  await expect(programs.nth(1)).toContainText("左半分 · 600 秒");
  await expect(programs.first()).not.toContainText("左半分");

  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "順に映す" }).click();
  const output = await popup;
  const sides = () =>
    shownColors(output, [
      [0.25, 0.5],
      [0.75, 0.5],
    ]);
  await expect.poll(sides, { timeout: 15_000 }).toEqual([RED, RED]);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect.poll(sides, { timeout: 15_000 }).toEqual([BLUE, BLACK]);
  await page.getByRole("button", { name: "前へ" }).click();
  await expect.poll(sides, { timeout: 15_000 }).toEqual([RED, RED]);

  // 映している作品の選択は、その場で効く。全部に使うと、赤にも効く。
  await page.getByRole("button", { name: "全部の作品に使う" }).click();
  await expect(programs.first()).toContainText("左半分");
  await expect.poll(sides, { timeout: 15_000 }).toEqual([RED, BLACK]);
  await page.reload();
  await expect(programs.first()).toContainText("左半分 · 600 秒");
});

test("今回映す作品だけを選ぶと、手でも自動でもそれだけが映る (#1112)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "公募",
    playSeconds: 5,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["緑", "rgb(0,255,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    await enter(page, await createWork(page, title, "public", paint(color)));
  }
  await page.reload();
  const dialog = page.locator("dialog[data-entry-order]");
  const choose = dialog.getByLabel("Cast で映す作品を選ぶ");
  const green = dialog.getByLabel("「緑」を映す");
  const openDialog = () =>
    collectionMenu(collection(page, "公募"), "作品の並びと長さ");
  const save = () => closeSaved(dialog);
  await openDialog();
  await expect(choose).not.toBeChecked();
  await expect(green).toBeHidden();
  await choose.check();
  await green.uncheck();
  await expect(dialog.locator("[data-program-count]")).toHaveText("2 / 3");
  await save();
  await openDialog();
  await expect(choose).toBeChecked();
  await expect(green).not.toBeChecked();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  // 応募は残っている。
  await expect(page.locator("[data-entries] [data-tile]")).toHaveCount(3);

  await relayCastApi(page);
  const back = page.url();
  const openCast = () =>
    collection(page, "公募").getByRole("link", { name: "Cast で開く" }).click();
  await openCast();
  const programs = page.locator('[data-part="programs"] li');
  await expect(programs).toHaveText([/^赤/, /^青/]);
  await expect(page.locator('[data-part="programs-note"]')).toHaveText(
    "3 作のうち、選んだ 2 作を並べています。"
  );
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "順に映す" }).click();
  const output = await popup;
  for (const color of [RED, BLUE, RED]) await expectColor(output, color);
  await page.getByRole("button", { name: "一時停止" }).click();
  await page.getByRole("button", { name: "前へ" }).click();
  await expectColor(output, BLUE);
  await page.locator('[data-control="end"]').click();

  // すべて外すと、全部ではなく、何も映らない。
  await page.goto(back);
  await openDialog();
  await dialog.getByRole("button", { name: "すべて外す" }).click();
  await save();
  await openCast();
  await expect(page.locator('[data-part="programs-note"]')).toContainText(
    "映す作品が選ばれていません。"
  );
  await expect(programs).toHaveCount(0);
  await expect(page.getByRole("button", { name: "順に映す" })).toBeDisabled();
});

test("映している間に公開をやめた作品は止まり、次の作品へ進む (#1443)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // 1 分ごとの確認を、1 秒ごとに縮める。
  await page.addInitScript(() => {
    const original = window.setInterval.bind(window);
    window.setInterval = ((run: () => void, wait?: number) =>
      original(run, wait === 60_000 ? 1000 : wait)) as typeof setInterval;
  });
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  const works: string[] = [];
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    const sketch = await createWork(page, title, "public", paint(color));
    await enter(page, sketch);
    works.push(sketch);
  }
  const path = new URL(page.url()).pathname.replace(/^\/ja/, "");
  const withdraw = async (sketch: string) => {
    const response = await page.request.delete(
      `${WEB_ORIGIN}/api${path}/entries/${sketch}`,
      { headers: { Origin: WEB_ORIGIN } }
    );
    expect(response.ok()).toBe(true);
  };

  await relayCastApi(page);
  await collection(page, "展示")
    .getByRole("link", { name: "Cast で開く" })
    .click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "順に映す" }).click();
  const output = await popup;
  await expectColor(output, RED);
  await withdraw(works[0]!);
  await expectColor(output, BLUE);
  const warning = page.locator('[data-part="warning"]');
  await expect(warning).toContainText("「赤」は公開をやめたか");

  // 進む先が無ければ、窓を開いたまま黒にする。
  await withdraw(works[1]!);
  await expect(warning).toContainText("「青」は公開をやめたか");
  await expectColor(output, BLACK);
  expect(output.isClosed()).toBe(false);
});

test("出力窓を開かずに、会場の模型に映した様子を順に見る (#1441)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    await enter(page, await createWork(page, title, "public", paint(color)));
  }
  await relayCastApi(page);
  await collection(page, "展示")
    .getByRole("link", { name: "模擬投影で見る" })
    .click();
  let popups = 0;
  page.on("popup", () => (popups += 1));
  await page.getByRole("button", { name: "順に映す" }).click();
  await expect(page.locator('[data-part="state"]')).toHaveText(
    "会場の模型に映しています"
  );

  /** 会場の絵の中で、赤・青に寄った点の数。 */
  const lit = async () => {
    const spots = Array.from({ length: 200 }, (_, i): [number, number] => [
      0.3 + ((i % 20) / 20) * 0.68,
      0.12 + (Math.floor(i / 20) / 10) * 0.86,
    ]);
    const colors = (await shownColors(page, spots)).map(
      (color) => color.split(",").map(Number) as [number, number, number]
    );
    return {
      red: colors.filter(([r, , b]) => r > b + 60).length,
      blue: colors.filter(([r, , b]) => b > r + 60).length,
    };
  };
  await expect
    .poll(async () => (await lit()).red, { timeout: 30_000 })
    .toBeGreaterThan(20);
  expect((await lit()).blue).toBe(0);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect
    .poll(async () => (await lit()).blue, { timeout: 30_000 })
    .toBeGreaterThan(20);
  expect((await lit()).red).toBe(0);
  expect(popups).toBe(0);

  // マッピングの編集へ移っても、戻っても続く。やめると主の窓に戻る。
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(page.locator('[data-map="way"]')).toBeVisible();
  await page.locator('[data-panel-toggle="check"]').click();
  await expect(page.locator('[data-surface="venue-lines"]')).toBeVisible();
  await page.getByLabel("模擬投影").uncheck();
  await expect(page.locator('[data-surface="venue-lines"]')).toBeHidden();
});

test("順に読む枠から、その作品を選んで会場の模型に映す (#1563)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, color] of [
    ["赤", "rgb(255,0,0)"],
    ["青", "rgb(0,0,255)"],
  ] as const) {
    await enter(page, await createWork(page, title, "public", paint(color)));
  }
  await page.reload();
  await page.locator("[data-entries] .card").filter({ hasText: "赤" }).click();
  const link = page
    .locator("dialog[data-focus-view]")
    .getByRole("link", { name: "模擬投影で見る" });
  const first = await link.getAttribute("href");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("[data-focus-title]")).toHaveText("青");
  // 読む場所を残すので、別のタブで開く。
  await expect(link).toHaveAttribute("target", "_blank");
  const second = (await link.getAttribute("href"))!;
  expect(second).not.toBe(first);

  await relayCastApi(page);
  await page.goto(second);
  await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
  const position = page.locator('[data-part="position"]');
  await expect(position).toHaveText("–/2");
  await page.getByRole("button", { name: "順に映す" }).click();
  await expect(position).toHaveText("2/2");
  await expect(page.locator('[data-part="state"]')).toHaveText(
    "会場の模型に映しています"
  );
});

test("映して確かめた演目と、その後に変わった演目を見分ける (#1113)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createStudioAsHost(page, { title: `E2E 上演 ${Date.now()}` });
  const stage = await createStage(page, "教室の壁", exhibition);
  await addCollection(page, {
    title: "展示",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  const red = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
  await enter(page, red);
  await enter(
    page,
    await createWork(page, "青", "public", paint("rgb(0,0,255)"))
  );
  const entries = `/api${new URL(page.url()).pathname.replace(/^\/ja/, "")}/entries`;

  await relayCastApi(page);
  await collection(page, "展示")
    .getByRole("link", { name: "模擬投影で見る" })
    .click();
  const programs = page.locator('[data-part="programs"] li');
  const count = page.locator('[data-part="checked-count"]');
  const detail = page.locator('[data-part="rehearsal"]');
  const mark = page.getByRole("button", { name: "確認済みにする" });
  await expect(count).toHaveText("2 作のうち 0 作が確認済みです。");
  await expect(programs.first()).toContainText("未確認 · 600 秒");
  await programs.first().getByRole("button").click();
  await expect(mark).toBeHidden();
  await expect(
    page.getByText("この作品を映すと、確認済みにできます。")
  ).toBeVisible();

  await page.getByRole("button", { name: "映す", exact: true }).click();
  await mark.click();
  await expect(programs.first()).toContainText("確認済み");
  await expect(programs.nth(1)).toContainText("未確認");
  await expect(count).toHaveText("2 作のうち 1 作が確認済みです。");
  await expect(detail).toContainText("模擬投影で確認しました。");
  await page.reload();
  await expect(programs.first()).toContainText("確認済み");

  // 作者が保存しただけでは変わらない。出し直すと、開いたままの画面でも分かる。
  await saveWork(page, red, paint("rgb(0,255,0)"));
  const works = page.locator('[data-panel-toggle="works"]');
  const reopen = async () => {
    await works.click();
    const read = page.waitForResponse(/\/api\/cast\/collections\//);
    await works.click();
    await read;
  };
  await reopen();
  await expect(programs.first()).toContainText("確認済み");
  const again = await page.request.post(`${WEB_ORIGIN}${entries}`, {
    headers: { Origin: WEB_ORIGIN },
    data: { sketch: red },
  });
  expect(again.status()).toBe(200);
  await reopen();
  await expect(programs.first()).toContainText("確認後に変更あり");
  await programs.first().getByRole("button").click();
  await expect(detail).toContainText("その後の変更: 出し直し");
  await expect(count).toHaveText("2 作のうち 0 作が確認済みです。");
});

test("ログインしていないスマホで、会場の模型に映った作品を見る (#1114)", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const studio = await createStudioAsHost(page, {
    title: `E2E 上演 ${Date.now()}`,
  });
  const stage = await createStage(page, "小さな城", exhibition);
  await addCollection(page, {
    title: "昨日の上演",
    playSeconds: 600,
    stage: `${WEB_ORIGIN}/stages/${stage}`,
  });
  for (const [title, visibility, color] of [
    ["赤", "public", "rgb(255,0,0)"],
    ["秘密", "unlisted", "rgb(0,255,0)"],
    ["青", "public", "rgb(0,0,255)"],
  ] as const) {
    await enter(page, await createWork(page, title, visibility, paint(color)));
  }

  // 見知らぬ人にも見えるように、スタジオとステージを公開にする。
  expect(
    await callApi(page, "PATCH", `/api/studios/${studio}`, {
      visibility: "public",
      joinPolicy: "invite",
    })
  ).toBe(200);
  const opened = await page.request.put(`${WEB_ORIGIN}/api/stages/${stage}`, {
    headers: { Origin: WEB_ORIGIN },
    data: {
      name: "小さな城",
      visibility: "public",
      scene: exhibition,
      revision: 1,
    },
  });
  expect(opened.status()).toBe(200);

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const phone = await context.newPage();
    await phone.goto(page.url());
    await relayCastApi(phone);
    await phone.getByRole("link", { name: "模擬投影で見る" }).click();

    // 始める前から、映す所と操作が見えている。
    await expect(phone.locator('[data-part="position"]')).toHaveText("–/2");
    await phone.getByRole("button", { name: "順に映す" }).click();
    const map = phone.locator(".cast-map");
    const lit = async (channel: number) => {
      const box = (await map.boundingBox())!;
      const spots = Array.from({ length: 400 }, (_, at) => {
        const x = box.x + (box.width * ((at % 20) + 0.5)) / 20;
        const y = box.y + (box.height * (Math.floor(at / 20) + 0.5)) / 20;
        return [x / 390, y / 844] as const;
      });
      return (await shownColors(phone, spots)).filter((color) => {
        const rgb = color.split(",").map(Number);
        return rgb.every((v, i) => i === channel || rgb[channel]! > v + 60);
      }).length;
    };
    await expect.poll(() => lit(0), { timeout: 20_000 }).toBeGreaterThan(5);
    await phone.getByRole("button", { name: "次へ" }).click();
    await expect.poll(() => lit(2), { timeout: 20_000 }).toBeGreaterThan(5);

    // 操作は、見ることだけ。限定公開の作品は、名前も出さない。
    await phone.locator('[data-panel-toggle="works"]').click();
    await expect(phone.locator('[data-part="programs"] li')).toHaveText([
      /^赤/,
      /^青/,
    ]);
    await expect(phone.locator("#cast-session")).toHaveText(
      "見るだけなら、ログインは要りません。自分で映すには: ログイン"
    );
    await expect(phone.locator('[data-panel-toggle="mapping"]')).toBeHidden();
    await expect(phone.locator("#cast-work")).toBeHidden();
  } finally {
    await context.close();
  }
});
