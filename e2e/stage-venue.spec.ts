import { expect, test, type Page } from "@playwright/test";

import { project, type Optics } from "../apps/web/src/lib/stages/calibrate";
import {
  cornersOf,
  standing,
  type Spot,
} from "../apps/web/src/lib/stages/venue-fit";
import { login } from "./helpers";
import { box, boxAt, hit, markAt, match, real, wall } from "./venue-light";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";

/** 実際の会場から作る専用の画面 (#1449)。エディタで合わせるところは stage-editor.spec.ts が見る。 */
const setup = (page: Page) => page.locator("[data-venue-setup]");
const more = (page: Page, kind: string) =>
  setup(page).locator(`[data-kind="${kind}"] [data-by="1"]`);
const next = (page: Page) => setup(page).locator("[data-next]");
const value = (page: Page, key: string) =>
  setup(page).locator(`[data-panels] [data-k="${key}"]`);
const panel = (page: Page, n: number) =>
  setup(page).locator(`[data-open="${n - 1}"]`);
const status = (page: Page) => setup(page).locator("[data-status]");
const saved = async (page: Page) => {
  const id = new URL(page.url()).pathname.split("/").at(-2)!;
  return (await page.request.get("/api/stages/" + id)).json();
};

async function open(page: Page) {
  await page.goto("/edit");
  await login(page);
  await page.goto("/stages");
  await page.getByRole("link", { name: "実際の会場から作る" }).click();
  await expect(setup(page)).toHaveAttribute("data-ready", "true");
}
async function displays(page: Page, count: number) {
  await open(page);
  for (let i = 0; i < count; i++) await more(page, "display").click();
  await next(page).click();
}

test("ディスプレイの大きさと間隔を入れると空間ができ、保存ボタンを押さずに残る", async ({
  page,
}) => {
  await open(page);
  await expect(next(page)).toBeDisabled();
  await more(page, "display").click();
  await more(page, "display").click();
  await expect(
    setup(page).locator('[data-kind="display"] [data-count]')
  ).toHaveText("2");
  await next(page).click();
  await expect(status(page)).toHaveText("保存済み");
  await expect(page).toHaveURL(/\/stages\/[^/]+\/edit\?start=venue$/);

  await value(page, "inches").fill("32");
  await value(page, "base").fill("100");
  await panel(page, 2).click();
  await value(page, "pixels").selectOption("3840x2160");
  await value(page, "gap").fill("30");
  // 次の欄へ移っても、フォーカスは失われない。
  await value(page, "gap").press("Tab");
  await expect(value(page, "base")).toBeFocused();
  await value(page, "base").fill("120.5");
  await setup(page).locator("[data-name]").fill("入口の展示");
  await expect(status(page)).toHaveText("保存済み");

  const { name, scene } = await saved(page);
  expect(name).toBe("入口の展示");
  expect(scene.projectors).toEqual([]);
  const [a, b] = scene.solids;
  expect([a.kind, a.pixels, b.pixels]).toEqual([
    "display",
    [1920, 1080],
    [3840, 2160],
  ]);
  expect(Math.hypot(a.params.w, a.params.h)).toBeCloseTo(32 * 0.0254, 6);
  expect(a.pos[1] - a.params.h / 2).toBeCloseTo(1, 6);
  expect(b.pos[1] - b.params.h / 2).toBeCloseTo(1.205, 6);
  expect(b.pos[0] - a.pos[0] - (a.params.w + b.params.w) / 2).toBeCloseTo(
    0.3,
    6
  );

  // 開き直しても、入れた値から続けられる。
  await page.reload();
  await expect(setup(page)).toHaveAttribute("data-ready", "true");
  await expect(value(page, "inches")).toHaveValue("32");
  await panel(page, 2).click();
  await expect(value(page, "gap")).toHaveValue("30");
  await expect(value(page, "base")).toHaveValue("120.5");
  await setup(page).locator('[data-go="cast"]:visible').click();
  await expect(page).toHaveURL((url) => url.origin === CAST_ORIGIN);
});

test("上に重ねる・縦にする・全部の台に写す操作が、模型と図に出る", async ({
  page,
}) => {
  await displays(page, 3);
  const shapes = setup(page).locator("[data-space] [data-pick]");
  await expect(shapes).toHaveCount(3);
  // 図からも選べる。
  await shapes.nth(2).click();
  await expect(panel(page, 3)).toHaveAttribute("aria-expanded", "true");
  await value(page, "to").selectOption("0");
  await value(page, "side").selectOption("above");
  await expect(value(page, "base")).toBeDisabled();
  await setup(page).locator('[data-do="turn"]').click();
  await setup(page).locator('[data-do="same"]').click();
  await expect(status(page)).toHaveText("保存済み");
  const { scene } = await saved(page);
  for (const s of scene.solids) {
    expect(s.pixels).toEqual([1080, 1920]);
    expect(s.params.h).toBeGreaterThan(s.params.w);
  }
  const [first, , third] = scene.solids;
  expect(third.pos[0]).toBeCloseTo(first.pos[0], 6);
  expect(third.pos[1]).toBeCloseTo(first.pos[1] + first.params.h + 0.05, 6);

  // 数字で入れた解像度と、床より下に入ったことが分かる。値を入れた直後のボタンも効く。
  await value(page, "pixels").selectOption("");
  await value(page, "px").fill("1000");
  await value(page, "side").selectOption("below");
  await value(page, "gap").fill("500");
  await setup(page).locator('[data-do="turn"]').click();
  await expect(setup(page).getByText("床より下に入っています")).toBeVisible();
  await expect(value(page, "px")).toHaveValue("1920");
  await expect(value(page, "py")).toHaveValue("1000");

  // 台数を減らして戻っても、残りは変わらない。
  await setup(page).locator("[data-back]:visible").click();
  await setup(page).locator('[data-kind="display"] [data-by="-1"]').click();
  await next(page).click();
  await expect(shapes).toHaveCount(2);
  await expect(status(page)).toHaveText("保存済み");
  expect((await saved(page)).scene.solids).toHaveLength(2);

  // 続きはいつものエディタで直せる。
  await setup(page).locator('[data-go="editor"]:visible').click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(page.locator('[data-part="app"]')).toHaveAttribute(
    "data-ready",
    "true"
  );
});

test("つないだ画面の解像度を、左から順に入れる", async ({ page }) => {
  await page.addInitScript(() => {
    const at = (label: string, left: number, width: number, ratio: number) => ({
      label,
      left,
      top: 0,
      width,
      height: (width * 9) / 16,
      devicePixelRatio: ratio,
    });
    const own = at("手元", 0, 1440, 2);
    Object.assign(window, {
      getScreenDetails: () =>
        Promise.resolve({
          currentScreen: own,
          screens: [
            at("右の画面", 3360, 1280, 1),
            own,
            at("左の画面", 1440, 1920, 2),
          ],
        }),
    });
  });
  await displays(page, 2);
  await setup(page).locator("[data-read]").click();
  await expect(setup(page).locator("[data-read-note]")).toContainText("2 台");
  await expect(value(page, "pixels").locator("option:checked")).toHaveText(
    "左の画面 (3840×2160)"
  );
  await expect(status(page)).toHaveText("保存済み");
  const { scene } = await saved(page);
  expect(scene.solids.map((s: { pixels: number[] }) => s.pixels)).toEqual([
    [3840, 2160],
    [1280, 720],
  ]);
});

test("保存できないときは理由とやり直しを出し、入れた値を失わない", async ({
  page,
}) => {
  await displays(page, 1);
  await expect(status(page)).toHaveText("保存済み");
  await page.route("**/api/stages/*", (route) => route.abort());
  await value(page, "base").fill("150");
  await expect(status(page)).toContainText("保存できていません");
  // 送れていない間は、ほかの画面へ進まない。
  await setup(page).locator('[data-go="editor"]:visible').click();
  await expect(status(page)).toContainText("保存できていません");
  await expect(value(page, "base")).toHaveValue("150");
  await page.unroute("**/api/stages/*");
  await setup(page).locator("[data-retry]").click();
  await expect(status(page)).toHaveText("保存済み");
  const { scene } = await saved(page);
  const [s] = scene.solids;
  expect(s.pos[1] - s.params.h / 2).toBeCloseTo(1.5, 6);
});

test.describe("プロジェクタの光を物の角に合わせる", () => {
  const picture = (page: Page) => setup(page).locator("[data-picture] svg");
  const result = (page: Page) => setup(page).locator("[data-result]");
  const forward = (page: Page) =>
    setup(page).locator("[data-forward]:visible").click();
  const add = (page: Page, kind: string) =>
    setup(page).locator(`[data-add-kind="${kind}"]`).click();
  const size = (page: Page, key: string) =>
    setup(page).locator(`[data-things] [data-k="${key}"]`);
  test("壁と箱の角に光を重ねて大きさを入れると、位置が決まり、輪郭が実物に重なる", async ({
    page,
  }) => {
    test.slow();
    await open(page);
    await more(page, "projector").click();
    await next(page).click();
    // 番号を映す窓を開く。
    const [output] = await Promise.all([
      page.waitForEvent("popup"),
      setup(page).locator('[data-outputs] [data-do="project"]').click(),
    ]);
    await expect(output).toHaveTitle("プロジェクタ 1");
    await forward(page);
    await expect(result(page)).toContainText("壁や箱を足してください");

    await add(page, "wall");
    // 大きさを入れるまで保存できる形にならないことを、隠さない。
    await expect(status(page)).toContainText("大きさを入れると保存します");
    for (const n of [0, 1, 2, 3]) await match(page, n, hit(wall, n));
    await expect(result(page)).toContainText("壁 1 の測った大きさ");
    await size(page, "width").fill("330");
    await size(page, "height").fill("140");
    await expect(result(page)).toContainText("位置が決まりました");

    await add(page, "box");
    for (const [key, cm] of [
      ["width", "120"],
      ["height", "120"],
      ["depth", "90"],
    ] as const)
      await size(page, key).fill(cm);
    for (const n of [0, 1]) await match(page, n, hit(box, n));
    // 動かしている途中の角は、位置を求め直しても動かない。
    await setup(page).locator('[data-corner="4"]').click();
    await page.keyboard.press("Shift+ArrowUp");
    const held = await markAt(page);
    await size(page, "width").fill("121");
    await expect(result(page)).toContainText("位置が決まりました");
    const first = await result(page).textContent();
    await size(page, "width").fill("120");
    await expect(result(page)).not.toHaveText(first!);
    expect(await markAt(page)).toEqual(held);
    // 図の下の札から選んでも、矢印と Enter で続けられる。
    for (const n of [4, 5]) await match(page, n, hit(box, n));
    await expect(setup(page).locator("[data-corner][data-set]")).toHaveCount(4);
    await expect(result(page)).toHaveAttribute("data-state", "ok");
    await expect(result(page)).not.toContainText("仮の値");
    await expect(status(page)).toHaveText("保存済み");

    const { scene } = await saved(page);
    expect(scene.solids.map((s: { kind: string }) => s.kind)).toEqual([
      "plane",
      "box",
    ]);
    const [p] = scene.projectors;
    expect(p.rough).toBeUndefined();
    const found: Optics = {
      ...real,
      pos: p.pos,
      rot: p.rot.map((n: number) => (n * Math.PI) / 180),
      throwRatio: p.throwRatio,
      shiftV: p.shiftV,
    };
    const [, b] = scene.solids;
    expect(Math.hypot(b.pos[0] - boxAt.x, b.pos[2] - boxAt.z)).toBeLessThan(
      0.05
    );
    // 合わせていない箱の下の角も、同じ画素に映る。
    const spot: Spot = {
      x: b.pos[0],
      z: b.pos[2],
      yaw: (b.rot[1] * Math.PI) / 180,
    };
    for (const n of [2, 3]) {
      const at = cornersOf(box)[n]!;
      const [a, c] = [
        project(found, standing(spot, at))!,
        project(real, standing(boxAt, at))!,
      ];
      expect(Math.hypot(a[0] - c[0], a[1] - c[1])).toBeLessThan(8);
    }

    // B で、窓も絵も暗くなる。
    await page.keyboard.press("b");
    await expect(picture(page).locator(".mark")).toHaveCount(0);
    await page.keyboard.press("b");
    await forward(page);
    await expect(picture(page).locator(".edge")).toHaveCount(16);

    // 開き直すと、同じ所から続けられる。合わせた印は残らない。
    const closed = output.waitForEvent("close");
    await page.reload();
    await closed;
    await expect(setup(page)).toHaveAttribute("data-ready", "true");
    await expect(size(page, "width")).toHaveValue("330");
    const [x, y] = await markAt(page);
    const [u, v] = hit(wall, 0);
    expect(Math.hypot(x! - u, y! - v)).toBeLessThan(4);
    await expect(setup(page).locator("[data-corner][data-set]")).toHaveCount(0);
    await forward(page);
    await setup(page).locator('[data-go="cast"]:visible').click();
    await expect(page).toHaveURL((url) => url.origin === CAST_ORIGIN);
  });

  test("会場に行く前に、壁と箱の大きさだけを作って残せる", async ({ page }) => {
    await open(page);
    await more(page, "display").click();
    await more(page, "projector").click();
    await more(page, "projector").click();
    await next(page).click();
    await expect(setup(page).locator('[data-go="cast"]')).toHaveCount(2);
    await expect(setup(page).locator('[data-go="cast"]:visible')).toHaveCount(
      0
    );
    await forward(page);
    await expect(setup(page).locator("[data-outputs] li")).toHaveCount(2);
    await forward(page);
    // ディスプレイの角も、位置をそろえる相手に選べる。
    await expect(setup(page).locator("[data-thing]")).toHaveText([
      /ディスプレイ 1/,
    ]);
    await add(page, "wall");
    await size(page, "width").fill("200");
    await size(page, "height").fill("0");
    await expect(size(page, "height")).toHaveAttribute("aria-invalid", "");
    await size(page, "height").fill("150");
    await size(page, "base").fill("30");
    await size(page, "name").fill("奥の壁");
    await expect(status(page)).toHaveText("保存済み");
    const { scene } = await saved(page);
    expect(scene.projectors.map((p: { rough?: boolean }) => p.rough)).toEqual([
      true,
      true,
    ]);
    const [display, made] = scene.solids;
    expect(made.name).toBe("奥の壁");
    expect(made.params).toEqual({ w: 2, h: 1.5 });
    expect(made.pos[1]).toBeCloseTo(0.3 + 0.75, 6);
    expect(made.pos[0] - 1).toBeGreaterThan(
      display.pos[0] + display.params.w / 2
    );

    await page.reload();
    await expect(setup(page)).toHaveAttribute("data-ready", "true");
    await forward(page);
    await forward(page);
    await expect(size(page, "base")).toHaveValue("30");
    await setup(page).locator('[data-do="remove"]').click();
    await expect(setup(page).locator("[data-thing]")).toHaveCount(1);
    await expect(status(page)).toHaveText("保存済み");
    expect((await saved(page)).scene.solids).toHaveLength(1);
  });
});

test("向きを変えたステージは、並べる画面ではなくエディタで開く", async ({
  page,
}) => {
  await displays(page, 1);
  await expect(status(page)).toHaveText("保存済み");
  const { id, name, visibility, revision, scene } = await saved(page);
  scene.solids[0].rot = [0, 30, 0];
  const response = await page.request.put("/api/stages/" + id, {
    headers: { Origin: WEB_ORIGIN },
    data: { name, visibility, revision, scene },
  });
  expect(response.status()).toBe(200);
  await page.reload();
  await expect(page.locator('[data-part="app"]')).toHaveAttribute(
    "data-ready",
    "true"
  );
});
