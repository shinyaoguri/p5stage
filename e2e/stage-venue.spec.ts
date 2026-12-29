import { expect, test, type Page } from "@playwright/test";

import { project, type Optics } from "../apps/web/src/lib/stages/calibrate";
import {
  cornersOf,
  standing,
  type Spot,
} from "../apps/web/src/lib/stages/venue-fit";
import { login } from "./helpers";
import {
  boards,
  box,
  boxAt,
  crate,
  deskHit,
  ground,
  groundHit,
  hit,
  markAt,
  match,
  parcel,
  real,
  ring,
  wall,
} from "./venue-light";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";

/** 実際の会場から作る専用の画面 (#1449)。エディタで合わせるところは stage-editor.spec.ts が見る。 */
const setup = (page: Page) => page.locator("[data-venue-setup]");
const more = (page: Page, kind: string) =>
  setup(page).locator(`[data-kind="${kind}"] [data-by="1"]`);
/** プロジェクタを、立体に当てるものとして足す。 */
const addLamp = async (page: Page) => {
  await more(page, "projector").click();
  await target(page, -1, "solid").check();
};
const target = (page: Page, at: number, to: "flat" | "solid") =>
  setup(page)
    .locator("[data-targets] fieldset")
    .nth(at)
    .locator(`[value="${to}"]`);
const next = (page: Page) => setup(page).locator("[data-next]");
const value = (page: Page, key: string) =>
  setup(page).locator(`[data-panels] [data-k="${key}"]`);
const panel = (page: Page, n: number) =>
  setup(page).locator(`[data-open="${n - 1}"]`);
const status = (page: Page) => setup(page).locator("[data-status]");
/** 入れたものが残った。 */
const stored = (page: Page) =>
  expect(status(page)).toHaveAttribute("data-save-state", "saved");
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
  await stored(page);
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
  await stored(page);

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
  await stored(page);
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
  await stored(page);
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
  await stored(page);
  const { scene } = await saved(page);
  expect(scene.solids.map((s: { pixels: number[] }) => s.pixels)).toEqual([
    [3840, 2160],
    [1280, 720],
  ]);
});

test("平らな面に映すプロジェクタは、映った絵の大きさと高さだけで終わる (#1477)", async ({
  page,
}) => {
  await open(page);
  const steps = setup(page).locator("[data-step]:visible");
  await more(page, "projector").click();
  // 何に映すかを答えるまで、手順が決まらない。
  await expect(next(page)).toBeDisabled();
  await target(page, 0, "solid").check();
  await expect(steps).toHaveCount(4);
  await target(page, 0, "flat").check();
  await expect(steps).toHaveCount(2);
  // 続けて足す分は、同じ答えから始める。
  await more(page, "projector").click();
  await expect(target(page, 1, "flat")).toBeChecked();
  await more(page, "display").click();
  await next(page).click();

  await expect(panel(page, 1)).toContainText("プロジェクタの画面 1");
  await expect(panel(page, 3)).toContainText("ディスプレイ 3");
  await value(page, "width").fill("300");
  await value(page, "height").fill("168.8");
  await value(page, "base").fill("90");
  await stored(page);
  const { scene } = await saved(page);
  expect(scene.projectors).toEqual([]);
  expect(scene.solids.map((s: { code: string }) => s.code)).toEqual([
    "PS1",
    "PS2",
    "DP1",
  ]);
  expect(scene.solids[0].params.w).toBeCloseTo(3, 6);
  expect(scene.solids[0].params.h).toBeCloseTo(1.688, 6);
  expect(scene.solids[0].pos[1]).toBeCloseTo(0.9 + 0.844, 6);

  // 開き直しても、プロジェクタとして数え、答えも残っている。
  await page.reload();
  await expect(setup(page)).toHaveAttribute("data-ready", "true");
  await setup(page).locator("[data-back]:visible").click();
  await expect(
    setup(page).locator('[data-kind="projector"] [data-count]')
  ).toHaveText("2");
  await expect(target(page, 0, "flat")).toBeChecked();
  // 1 台だけを立体に変えると、光を合わせる手順が足される。
  await target(page, 1, "solid").check();
  await expect(steps).toHaveCount(5);
  await next(page).click();
  await expect(setup(page).locator("[data-open]")).toHaveCount(2);
  await setup(page).locator("[data-forward]:visible").click();
  // 番号は、どの手順でも、Cast や模型の出力の番号とも同じ (#1514)。
  const row = setup(page).locator("[data-outputs] li");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("プロジェクタ 2");
  await expect(row.locator(".vs-monitor text")).toHaveText("2");
  await stored(page);
  await page.reload();
  await expect(setup(page)).toHaveAttribute("data-ready", "true");
  await setup(page).locator("[data-back]:visible").click();
  await expect(target(page, 0, "flat")).toBeChecked();
  await expect(target(page, 1, "solid")).toBeChecked();
  // 答えを入れ替えても、番号は入れ替わらない。
  await target(page, 0, "solid").check();
  await target(page, 1, "flat").check();
  await next(page).click();
  await expect(panel(page, 1)).toContainText("ディスプレイ 3");
  await expect(panel(page, 2)).toContainText("プロジェクタの画面 2");
  await expect(setup(page).locator('[data-pick="0"] + .number')).toHaveText(
    "3"
  );
  await setup(page).locator("[data-forward]:visible").click();
  await expect(row).toContainText("プロジェクタ 1");
  await stored(page);
  const mixed = (await saved(page)).scene;
  expect(mixed.projectors.map((p: { code: string }) => p.code)).toEqual([
    "PJ1",
  ]);
  expect(mixed.solids.map((s: { code: string }) => s.code)).toEqual([
    "DP1",
    "PS2",
  ]);
});

/** どの手順の説明も、折り返して 2 行までに収まる (#1519)。 */
async function brief(page: Page) {
  const lines = await setup(page)
    .locator(".vs-side p:visible")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const { height, fontSize } = getComputedStyle(node);
        const line = parseFloat(getComputedStyle(node).lineHeight);
        return {
          words: node.textContent.trim(),
          rows: Math.round(
            parseFloat(height) / (line || parseFloat(fontSize) * 1.5)
          ),
        };
      })
    );
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter(({ rows }) => rows > 2)).toEqual([]);
}
/** 全部の手順を、合わせずに通る。 */
async function walk(page: Page) {
  await more(page, "display").click();
  await more(page, "projector").click();
  await target(page, 0, "flat").check();
  await more(page, "projector").click();
  await target(page, 1, "solid").check();
  await brief(page);
  await next(page).click();
  await brief(page);
  const forward = setup(page).locator("[data-forward]:visible");
  await forward.click();
  await brief(page);
  await forward.click();
  await brief(page);
  await setup(page).locator('[data-add-kind="floor"]').click();
  await brief(page);
  await forward.click();
  await brief(page);
  // 合わせていなければ、合わせる手順へ戻るボタンが主になる。
  await expect(
    setup(page).locator(".vs-side .button-primary:visible")
  ).toHaveAttribute("data-back", "");
}
test("どの手順の説明も 2 行までに収まる (#1519)", async ({ page }) => {
  await open(page);
  await walk(page);
});

test.describe("英語の表示", () => {
  test("どの手順の説明も 2 行までに収まる (#1519)", async ({ page }) => {
    await page.goto("/edit");
    await login(page);
    await page.goto("/stages/new?start=venue");
    await expect(setup(page)).toHaveAttribute("data-ready", "true");
    await walk(page);
  });

  test.use({
    extraHTTPHeaders: {
      "X-Test-Environment": "production",
      "X-Test-English": "production",
      "X-Test-Editing": "production",
      "X-Test-Cast": "production",
    },
  });
  for (const width of [1024, 1280])
    test(`幅 ${width} px で、右の欄が画面に収まる (#1515)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/edit");
      await login(page);
      await page.goto("/stages/new?start=venue");
      await expect(setup(page)).toHaveAttribute("data-ready", "true");
      await more(page, "display").click();
      await more(page, "display").click();
      const fits = async () => {
        const side = setup(page).locator(".vs-side:visible");
        const [right, over] = await side.evaluate((node) => [
          node.getBoundingClientRect().right,
          node.scrollWidth - node.clientWidth,
        ]);
        expect(right).toBeLessThanOrEqual(width);
        expect(over).toBeLessThanOrEqual(0);
      };
      await fits();
      await next(page).click();
      await expect(
        setup(page).getByText("Use this size and resolution for every display")
      ).toBeVisible();
      await fits();
    });
});

test("平らな面のプロジェクタどうしは、重なりの幅を入れて並べられる (#1493)", async ({
  page,
}) => {
  await open(page);
  await more(page, "display").click();
  await more(page, "projector").click();
  await target(page, 0, "flat").check();
  await more(page, "projector").click();
  await next(page).click();
  const names = await setup(page).locator("[data-open]").allTextContents();
  const at = (name: string) => names.findIndex((x) => x.includes(name));
  const [first, last] = [
    at("プロジェクタの画面"),
    names.findLastIndex((x) => x.includes("プロジェクタの画面")),
  ];
  await setup(page).locator(`[data-open="${last}"]`).click();
  await value(page, "to").selectOption(String(first));
  await value(page, "lap").fill("40");
  await value(page, "base").focus();
  await expect(value(page, "gap")).toHaveValue("0");
  await expect(setup(page).locator(".vs-space .lap")).toHaveCount(1);
  await stored(page);
  const { scene } = await saved(page);
  const [a, b] = scene.solids.filter((s: { code: string }) =>
    s.code.startsWith("PS")
  );
  expect(Math.abs(b.pos[0] - a.pos[0])).toBeCloseTo(a.params.w - 0.4, 5);

  await page.reload();
  await expect(setup(page)).toHaveAttribute("data-ready", "true");
  await setup(page).locator(`[data-open="${last}"]`).click();
  await expect(value(page, "lap")).toHaveValue("40");
  // 間隔を入れると、重なりは 0 に戻る。ディスプレイの隣では、重ねられない。
  await value(page, "gap").fill("10");
  await value(page, "base").focus();
  await expect(value(page, "lap")).toHaveValue("0");
  await value(page, "to").selectOption(String(at("ディスプレイ")));
  await expect(value(page, "lap")).toBeDisabled();
});

test("保存できないときは理由とやり直しを出し、入れた値を失わない", async ({
  page,
}) => {
  await displays(page, 1);
  await stored(page);
  await page.route("**/api/stages/*", (route) => route.abort());
  await value(page, "base").fill("150");
  await expect(status(page)).toContainText("オフライン");
  // 送れていない間は、ほかの画面へ進まない。
  await setup(page).locator('[data-go="editor"]:visible').click();
  await expect(status(page)).toContainText("オフライン");
  await expect(value(page, "base")).toHaveValue("150");
  await page.unroute("**/api/stages/*");
  await setup(page).getByRole("button", { name: "再試行" }).click();
  await stored(page);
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
    await addLamp(page);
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
    await expect(setup(page).locator("[data-waiting]")).toBeVisible();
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
    await stored(page);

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
    // 壁の 4 本と、箱の見える 9 本。箱の裏側の 3 本は映さない (#1517)。
    await expect(picture(page).locator(".edge")).toHaveCount(13);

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

  test("直角の 2 面から始めると、箱は測らずに決まり、間違えた角を教わって戻せる (#1480)", async ({
    page,
  }) => {
    test.slow();
    await open(page);
    await addLamp(page);
    await next(page).click();
    await forward(page);
    const undo = setup(page).locator("[data-undo]");
    const redo = setup(page).locator("[data-redo]");
    const doubts = setup(page).locator("[data-doubts]");
    await expect(undo).toBeDisabled();

    await add(page, "corner");
    for (const [key, cm] of [
      ["width", "70"],
      ["depth", "60"],
      ["height", "45"],
      ["base", "70"],
    ] as const)
      await size(page, key).fill(cm);
    for (const n of [0, 1, 2, 3, 4, 5])
      await match(page, n, deskHit(boards, n));
    await expect(result(page)).toContainText("位置が決まりました");

    // 箱は、机の高さから始まる。大きさは入れない。
    await add(page, "box");
    await expect(size(page, "base")).toHaveValue("70");
    for (const n of [0, 1, 2, 3]) await match(page, n, deskHit(parcel, n));
    await expect(result(page)).toContainText("奥の角も合わせると");
    for (const n of [4, 5, 6]) await match(page, n, deskHit(parcel, n));
    await expect(size(page, "width")).toHaveAttribute(
      "placeholder",
      /^自動 2[567](\.\d)?$/
    );
    await expect(size(page, "width")).toHaveValue("");
    await expect(doubts).toBeHidden();
    // 机の面が描かれ、名前どうしは重ならず、見回せる (#1520)。
    const model = setup(page).locator("[data-model]");
    await expect(model.locator(".desk")).toHaveCount(1);
    const [one, two] = await model
      .locator("text:not(.number)")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().toJSON())
      );
    expect(one.bottom <= two.top || two.bottom <= one.top).toBe(true);
    const seen = () => model.locator(".desk").getAttribute("points");
    const before = await seen();
    const at = (await model.boundingBox())!;
    await page.mouse.move(at.x + 200, at.y + 40);
    await page.mouse.down();
    await page.mouse.move(at.x + 300, at.y + 50, { steps: 3 });
    await page.mouse.up();
    expect(await seen()).not.toBe(before);
    await model.focus();
    const dragged = await seen();
    await page.keyboard.press("ArrowLeft");
    expect(await seen()).not.toBe(dragged);

    await stored(page);

    const { scene } = await saved(page);
    expect(scene.solids.map((s: { code: string }) => s.code)).toEqual([
      "CN1L",
      "CN1R",
      "CN1T",
      "BX1",
    ]);
    const { w, h, d } = scene.solids[3].params;
    for (const [found, real] of [
      [w, 0.26],
      [h, 0.18],
      [d, 0.16],
    ])
      expect(Math.abs(found - real)).toBeLessThan(0.02);

    // 1 つを取り違えると、その角を名指しする。
    const [x, y] = deskHit(parcel, 2);
    await match(page, 2, [x + 90, y - 60]);
    await expect(
      doubts.getByRole("button", { name: "箱 1 · 3" })
    ).toBeVisible();
    await setup(page).locator('[data-corner="0"]').click();
    await doubts.getByRole("button", { name: "箱 1 · 3" }).click();
    await expect(setup(page).locator('[data-corner="2"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    // 元に戻すと、間違える前の角に戻る。やり直しもできる。
    const wrong = await markAt(page);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(doubts).toBeHidden();
    const [u, v] = await markAt(page);
    expect(Math.hypot(u! - x, v! - y)).toBeLessThan(2);
    await redo.click();
    expect(await markAt(page)).toEqual(wrong);
    await undo.click();

    // ずれた角があるまま消しても、戻せば続きから直せる。
    await redo.click();
    await expect(doubts).toBeVisible();
    await setup(page).locator('[data-do="remove"]').click();
    await expect(setup(page).locator("[data-thing]")).toHaveCount(1);
    await undo.click();
    await expect(setup(page).locator("[data-thing]")).toHaveCount(2);
    await expect(setup(page).locator("[data-corner][data-set]")).toHaveCount(7);
    await expect(doubts).toBeVisible();
    await undo.click();
    await expect(doubts).toBeHidden();

    // 開き直しても、直角の 2 面は 1 つの物のまま。
    await stored(page);
    await page.reload();
    await expect(setup(page)).toHaveAttribute("data-ready", "true");
    await expect(setup(page).locator("[data-thing]")).toHaveText([
      /直角の面 1/,
      /箱 1/,
    ]);
    await expect(size(page, "depth")).toHaveValue("60");
  });

  test("壁と床の 6 点から始めると、前の箱は測らずに決まり、開き直しても残る (#1492)", async ({
    page,
  }) => {
    test.slow();
    await open(page);
    await addLamp(page);
    await next(page).click();
    await forward(page);
    await add(page, "floor");
    for (const [key, cm] of [
      ["width", "240"],
      ["height", "150"],
      ["depth", "160"],
    ] as const)
      await size(page, key).fill(cm);
    for (const n of [0, 1, 2, 3, 4, 5])
      await match(page, n, groundHit(ground, n));
    await expect(result(page)).toContainText("位置が決まりました");
    await add(page, "box");
    for (const n of [0, 1, 2, 3, 4, 5, 6])
      await match(page, n, groundHit(crate, n));
    await expect(size(page, "width")).toHaveAttribute(
      "placeholder",
      /^自動 (49|50|51)(\.\d)?$/
    );
    await expect(setup(page).locator("[data-doubts]")).toBeHidden();
    await stored(page);

    const { scene } = await saved(page);
    expect(scene.solids.map((s: { code: string }) => s.code)).toEqual([
      "WF1W",
      "WF1F",
      "BX1",
    ]);
    await page.reload();
    await expect(setup(page)).toHaveAttribute("data-ready", "true");
    await expect(setup(page).locator("[data-thing]")).toHaveText([
      /壁と床 1/,
      /箱 1/,
    ]);
    await expect(size(page, "depth")).toHaveValue("160");
  });

  test("箱を 3 台で囲んでも、位置を求めている間に画面が止まらない (#1491)", async ({
    page,
  }) => {
    test.slow();
    await open(page);
    for (let i = 0; i < 3; i++) await addLamp(page);
    await next(page).click();
    await forward(page);
    await add(page, "box");
    for (const key of ["width", "height", "depth"] as const)
      await size(page, key).fill("140");
    await page.evaluate(() => {
      const kept = window as unknown as { longest: number };
      kept.longest = 0;
      new PerformanceObserver((list) => {
        for (const { duration } of list.getEntries())
          kept.longest = Math.max(kept.longest, duration);
      }).observe({ type: "longtask" });
    });
    for (const [i, corners] of ring.entries()) {
      await setup(page).locator(`[data-lamp-tab="${i}"]`).click();
      for (const [n, px] of corners) await match(page, n, px);
    }
    await expect(result(page)).toContainText("位置が決まりました");
    await expect(result(page)).not.toHaveAttribute("data-busy");
    // 求める計算は 1 回に何百 ms もかかる。画面の外で動いていれば、ここには出てこない。
    expect(
      await page.evaluate(
        () => (window as unknown as { longest: number }).longest
      )
    ).toBeLessThan(500);
    await stored(page);
    const { scene } = await saved(page);
    expect(scene.projectors).toHaveLength(3);
    // どの 2 台の間も、箱を囲む正三角形の 1 辺になる。
    const at = scene.projectors.map((p: { pos: number[] }) => p.pos);
    for (const [a, b] of [
      [0, 1],
      [1, 2],
      [2, 0],
    ])
      expect(
        Math.hypot(...[0, 1, 2].map((k) => at[a!][k] - at[b!][k]))
      ).toBeCloseTo(5 * Math.sqrt(3), 0);
  });

  test("今するべき操作だけが主のボタンになり、物を選ぶ所から始まる (#1516・#1518)", async ({
    page,
    context,
  }) => {
    await open(page);
    await addLamp(page);
    await more(page, "display").click();
    await next(page).click();
    await forward(page);
    const lead = setup(page)
      .locator(".vs-side, .vs-body")
      .locator(".button-primary:visible");
    await expect(lead).toHaveText(["映す"]);
    const skip = setup(page).locator("[data-forward]:visible");
    await expect(skip).toHaveText("大きさだけ先に入れる");
    await skip.click();

    // 合わせなくてよいディスプレイは、選ばれずに後ろにある。
    const things = setup(page).locator("[data-things]");
    await expect(things.locator('[aria-expanded="true"]')).toHaveCount(0);
    await expect(result(page)).toContainText("光を当てる壁や箱");
    await expect(things.locator("button").first()).toHaveAttribute(
      "data-add-kind",
      /./
    );
    await expect(things.locator("button").last()).toContainText(
      "ディスプレイ 2"
    );
    await expect(lead).toHaveText(["映す"]);
    await add(page, "wall");
    await size(page, "width").fill("330");
    await size(page, "height").fill("140");
    await expect(lead).toHaveText(["映す"]);

    const opened = context.waitForEvent("page");
    await lead.click();
    await opened;
    await expect(lead).toHaveText(["角に重なった"]);
    for (const n of [0, 1, 2, 3]) await match(page, n, hit(wall, n));
    await expect(result(page)).toHaveAttribute("data-state", "ok");
    await expect(lead).toHaveText(["次へ"]);
    await lead.click();
    await expect(lead).toHaveText([/Cast で開く/]);
    // 映すのをやめると、また映すところから。
    await setup(page).locator("[data-project]").click();
    await expect(lead).toHaveText(["映す"]);
  });

  test("会場に行く前に、壁と箱の大きさだけを作って残せる", async ({ page }) => {
    await open(page);
    await more(page, "display").click();
    await addLamp(page);
    await addLamp(page);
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
      /ディスプレイ 3/,
    ]);
    await add(page, "wall");
    await size(page, "width").fill("200");
    await size(page, "height").fill("0");
    await expect(size(page, "height")).toHaveAttribute("aria-invalid", "");
    await size(page, "height").fill("150");
    await size(page, "base").fill("30");
    await size(page, "name").fill("奥の壁");
    await stored(page);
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
    await stored(page);
    expect((await saved(page)).scene.solids).toHaveLength(1);
  });
});

test("向きを変えたステージは、並べる画面ではなくエディタで開く", async ({
  page,
}) => {
  await displays(page, 1);
  await stored(page);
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
