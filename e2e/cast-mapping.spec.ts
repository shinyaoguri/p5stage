/**
 * Cast のマッピング (#1225 / ADR 0151 の追記)。四隅・切り出し・マスクが出力窓の絵になること。
 *
 * 合わせた結果は、出力窓に**実際に出ている画素**で見る。
 */

import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

import {
  quadHomography,
  transformPoint,
  type Point,
} from "../packages/shared/src/cast-geometry";

import type { StageScene } from "../apps/web/src/lib/stages/model";

import {
  createStage,
  createWork,
  fitsReady,
  mapBy,
  openConsole,
  openMappingSettings,
  openPanel,
  paint,
  pickSurface,
  relayCastApi,
  selectWork,
  shownColors,
  startInNewOutput,
  surfaceRow,
  type Spot,
} from "./cast-stage";
import { login, loginAsSecondViewer } from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";

const RED = "255,0,0";
const GREEN = "0,255,0";
const BLUE = "0,0,255";
const YELLOW = "255,255,0";
const BLACK = "0,0,0";

/** 左上が赤・右上が緑・左下が青・右下が黄の作品。どこが映っているかを色で見分ける。 */
const quarters = (size = "innerWidth, innerHeight"): string => `
const canvas = document.createElement("canvas");
[canvas.width, canvas.height] = [${size}];
canvas.style.display = "block";
document.body.append(canvas);
const context = canvas.getContext("2d");
const draw = () => {
  const [w, h] = [canvas.width / 2, canvas.height / 2];
  ["rgb(255,0,0)", "rgb(0,255,0)", "rgb(0,0,255)", "rgb(255,255,0)"].forEach(
    (color, index) => {
      context.fillStyle = color;
      context.fillRect((index % 2) * w, Math.floor(index / 2) * h, w, h);
    }
  );
  requestAnimationFrame(draw);
};
draw();
`;

/** 出力の左半分・右半分の、上の段と下の段。 */
const LEFT_TOP: Spot = [0.25, 0.25];
const LEFT_BOTTOM: Spot = [0.25, 0.75];
const RIGHT_TOP: Spot = [0.75, 0.25];
const RIGHT_BOTTOM: Spot = [0.75, 0.75];
const CORNERS = [LEFT_TOP, RIGHT_TOP, LEFT_BOTTOM, RIGHT_BOTTOM];
const WHOLE = [RED, GREEN, BLUE, YELLOW];

const expectColors = (
  window: Page,
  spots: readonly Spot[],
  colors: readonly string[]
) =>
  expect
    .poll(() => shownColors(window, spots), { timeout: 15_000 })
    .toEqual(colors);

/** 見ない絵のパネルを畳み、描く数を減らす。 */
async function onlyVenue(page: Page): Promise<void> {
  for (const name of ["art", "front"])
    await page.locator(`[data-pane="${name}"] .pane-head`).click();
}

const tool = (page: Page, name: string) => page.locator(`[data-map="${name}"]`);
/** 自動保存の状態。 */
const status = (page: Page) => tool(page, "save-state");
/** 動かした形が残るまで待つ。 */
const expectKept = async (page: Page): Promise<void> => {
  await expect(status(page)).toHaveAttribute("data-save-state", "saved");
  await expect(status(page)).toBeVisible();
};
/** いまの形を残し、続きは複製のほうを触る。 */
async function editCopy(page: Page): Promise<void> {
  await expectKept(page);
  await openMappingSettings(page);
  await tool(page, "duplicate").click();
  await expect(tool(page, "save-title")).toHaveText(/ のコピー$/);
}
/** 複製の元を、保存した所から開き直す。 */
async function openOriginal(page: Page): Promise<void> {
  await expectKept(page);
  await openMappingSettings(page);
  const title = await tool(page, "save-title").innerText();
  const label = title.replace(/ のコピー$/, "");
  await tool(page, "save-list").selectOption({ label });
  await expect(tool(page, "save-title")).toHaveText(label);
}
const point = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function setNumber(page: Page, name: string, value: number) {
  await tool(page, name).fill(String(value));
  await tool(page, name).press("Enter");
}

async function movePoint(page: Page, name: string, x: number, y: number) {
  await point(page, name).focus();
  await setNumber(page, "point-x", x);
  await setNumber(page, "point-y", y);
}

/** 面を、出力の右半分だけに映す形にする。 */
async function shrinkToRight(page: Page): Promise<void> {
  await movePoint(page, "左上", 960, 0);
  await movePoint(page, "左下", 960, 1080);
}

/** 右半分に縮めた 4 色の作品で、左が黒、右が 4 色になっていること。 */
const RIGHT_HALF: readonly Spot[] = [
  LEFT_TOP,
  LEFT_BOTTOM,
  [0.6, 0.25],
  [0.9, 0.25],
  [0.6, 0.75],
  [0.9, 0.75],
];
const SHRUNK = [BLACK, BLACK, ...WHOLE];

async function perform(page: Page, code: string): Promise<Page> {
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "四色", "public", code);
  await relayCastApi(page);
  await openConsole(page);
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  return output;
}

test("四隅・切り出し・マスクが出力窓に出て、外側と塗った所は黒になる", async ({
  page,
}) => {
  const output = await perform(page, quarters());
  await expectColors(output, CORNERS, WHOLE);

  await shrinkToRight(page);
  await expectColors(output, RIGHT_HALF, SHRUNK);

  // 右半分だけを切り出すと、同じ場所に緑と黄だけが出る。
  await setNumber(page, "source-x", 960);
  await expect(tool(page, "source-width")).toHaveValue("960");
  await expectColors(output, RIGHT_HALF, [
    BLACK,
    BLACK,
    GREEN,
    GREEN,
    YELLOW,
    YELLOW,
  ]);

  // 2 枚目の面は前に重なる。全体を映す面を左半分に置く。
  await tool(page, "add-face").click();
  await movePoint(page, "左上", 0, 0);
  await movePoint(page, "左下", 0, 1080);
  await movePoint(page, "右上", 960, 0);
  await movePoint(page, "右下", 960, 1080);
  await expectColors(
    output,
    [[0.1, 0.25], [0.4, 0.25], [0.1, 0.75], [0.4, 0.75], ...CORNERS.slice(3)],
    [...WHOLE, YELLOW]
  );

  // マスクは面より前。足した直後は、出力の中央の 1/4 の大きさ。
  await expect(tool(page, "source")).toBeVisible();
  await tool(page, "add-mask").click();
  // 選んでいるものに要らない欄は出さない。出力が 1 つなら、出力の選択も出さない。
  await expect(tool(page, "source")).toBeHidden();
  await expect(tool(page, "output-row")).toBeHidden();
  const middle: Spot[] = [
    [0.4, 0.55],
    [0.6, 0.6],
    [0.5, 0.45],
    [0.4, 0.3],
  ];
  await expectColors(output, middle, [BLACK, BLACK, BLACK, GREEN]);
  // 上の辺の真ん中を下へ凹ませると、そこだけ映像が戻る。
  await tool(page, "add-point").click();
  await setNumber(page, "point-y", 560);
  await expectColors(output, middle, [BLACK, BLACK, GREEN, GREEN]);

  // 隠すと効かなくなり、戻すと同じ形で効く。ロックすると動かせない (#1456)。
  const hideMask = page.getByRole("button", { name: "マスク 1を隠す" });
  await hideMask.click();
  await expectColors(output, middle, [YELLOW, YELLOW, GREEN, GREEN]);
  await hideMask.click();
  await expectColors(output, middle, [BLACK, BLACK, GREEN, GREEN]);
  const lockMask = page.getByRole("button", { name: "マスク 1をロック" });
  await lockMask.click();
  await expect(tool(page, "point-y")).toBeDisabled();
  await expect(tool(page, "remove")).toBeDisabled();
  await expect(point(page, "頂点 1")).toBeHidden();
  await lockMask.click();

  await tool(page, "remove").click();
  await expectColors(output, middle, [YELLOW, YELLOW, GREEN, GREEN]);
});

test("ドラッグと矢印キーで動かす。ありえない形へ引いても映り続ける", async ({
  page,
}) => {
  const output = await perform(page, quarters());
  await expectColors(output, CORNERS, WHOLE);
  const box = (await tool(page, "box").boundingBox())!;
  const drag = async (name: string, to: Spot) => {
    await point(page, name).hover();
    await page.mouse.down();
    await page.mouse.move(
      box.x + box.width * to[0],
      box.y + box.height * to[1],
      {
        steps: 8,
      }
    );
    await page.mouse.up();
  };

  await drag("左上", [0.5, 0]);
  await drag("左下", [0.5, 1]);
  await expectColors(output, RIGHT_HALF, SHRUNK);
  // 操作画面の枠の中にも、同じ絵が出ている。
  const { width, height } = page.viewportSize()!;
  await expectColors(
    page,
    RIGHT_HALF.map(([x, y]): Spot => [
      (box.x + box.width * x) / width,
      (box.y + box.height * y) / height,
    ]),
    SHRUNK
  );

  const before = Number(await tool(page, "point-x").inputValue());
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(tool(page, "point-x")).toHaveValue(String(before - 2));
  // 出力窓を見ながらでも動かせる。
  await output.keyboard.press("ArrowRight");
  await expect(tool(page, "point-x")).toHaveValue(String(before - 1));

  // 向かいの隅の先まで引いても、凸でなくなる手前で止まる。
  await drag("左上", [1, 1]);
  const [x, y] = await Promise.all(
    ["point-x", "point-y"].map(async (name) =>
      Number(await tool(page, name).inputValue())
    )
  );
  expect(x! < 1900 && y! < 1070).toBe(true);
  await expectColors(output, [[0.98, 0.95], LEFT_TOP], [YELLOW, BLACK]);
  await setNumber(page, "point-x", 99999);
  await expectColors(output, [[0.98, 0.95], LEFT_TOP], [YELLOW, BLACK]);

  await tool(page, "reset").click();
  await expectColors(output, CORNERS, WHOLE);
});

test("出力の絵を拡大して細かく合わせる。見る倍率だけが変わる (#1455)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const output = await perform(page, quarters());
  await expectColors(output, CORNERS, WHOLE);
  const box = tool(page, "box");
  const map = tool(page, "map");
  const zoom = (name: string) => map.locator(`[data-zoom="${name}"]`);
  const whole = (await box.boundingBox())!;
  const handle = (await point(page, "右下").boundingBox())!;

  // 右下のつまみの上で拡大すると、つまみは同じ所に同じ大きさで残る。
  await point(page, "右下").hover();
  await page.mouse.wheel(0, -1000);
  await expect(zoom("fit")).toHaveText("448%");
  const near = (await point(page, "右下").boundingBox())!;
  expect([near.width, near.height]).toEqual([handle.width, handle.height]);
  // ホイールの位置は整数の画素で届くので、1px までのずれが倍率の分だけ広がる。
  for (const key of ["x", "y"] as const)
    expect(Math.abs(near[key] - handle[key])).toBeLessThan(4.5);
  const large = (await box.boundingBox())!;
  expect(large.width / whole.width).toBeCloseTo(4.48, 1);
  await expectColors(output, CORNERS, WHOLE);

  // 引いた距離は、拡大した枠の大きさで数える。
  const middle = [near.x + near.width / 2, near.y + near.height / 2] as const;
  await page.mouse.down();
  await page.mouse.move(middle[0] - 96, middle[1], { steps: 4 });
  await page.mouse.up();
  const moved = 1920 - Number(await tool(page, "point-x").inputValue());
  expect(Math.abs(moved - (96 / large.width) * 1920)).toBeLessThan(1.5);

  // 何も無い所を引くと、絵だけが動く。
  const empty = [middle[0] - 160, middle[1] - 60] as const;
  await page.mouse.move(...empty);
  await page.mouse.down();
  await page.mouse.move(empty[0] + 50, empty[1] + 30, { steps: 4 });
  await page.mouse.up();
  const panned = (await box.boundingBox())!;
  expect(panned.x - large.x).toBeCloseTo(50, 0);
  expect(panned.y - large.y).toBeCloseTo(30, 0);
  expect(1920 - Number(await tool(page, "point-x").inputValue())).toBe(moved);

  // 1 つの操作で全体に戻る。続けてキーボードだけで拡大し、動かす。
  await zoom("fit").click();
  await expect.poll(() => box.boundingBox()).toEqual(whole);
  await zoom("in").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(zoom("fit")).toHaveText("225%");
  const before = (await box.boundingBox())!;
  await page.keyboard.press("ArrowRight");
  const after = (await box.boundingBox())!;
  expect(after.x).toBeLessThan(before.x);
  // 見えていないつまみへ移ると、そこまで動く。
  await point(page, "左上").focus();
  const inside = (await point(page, "左上").boundingBox())!;
  const view = (await map.boundingBox())!;
  expect(inside.x).toBeGreaterThanOrEqual(view.x);
  expect(inside.y).toBeGreaterThanOrEqual(view.y);
  // 矢印キーは、絵ではなく配置を動かす。
  expect(1920 - Number(await tool(page, "point-x").inputValue())).toBe(1920);
});

test("作品の大きさが違っても、選んだ合わせ方で映す", async ({ page }) => {
  const output = await perform(page, quarters("540, 540"));
  // 収める: 高さに合わせ、左右は黒。
  const edges: Spot[] = [
    [0.05, 0.25],
    [0.3, 0.25],
    [0.7, 0.75],
    [0.95, 0.75],
  ];
  await expectColors(output, edges, [BLACK, RED, YELLOW, BLACK]);
  await openMappingSettings(page);
  await tool(page, "fit").selectOption("cover");
  await expectColors(output, edges, [RED, RED, YELLOW, YELLOW]);
  // 埋めるは上下が切れるので、上端は作品の途中になる。引き伸ばすと全体が出る。どちらも 4 色。
  await tool(page, "fit").selectOption("stretch");
  await expectColors(output, CORNERS, WHOLE);
});

test("作品のコードから偽の並びを送っても、形も暗転も終了も変わらない", async ({
  page,
}) => {
  const canvas = { width: 1920, height: 1080 };
  const forged = {
    channel: "p5stage",
    message: {
      type: "layout",
      layout: {
        canvas,
        fit: "contain",
        output: {
          size: canvas,
          faces: [
            {
              source: { x: 0, y: 0, ...canvas },
              quad: {
                topLeft: { x: 0, y: 0 },
                topRight: { x: 1920, y: 0 },
                bottomRight: { x: 1920, y: 1080 },
                bottomLeft: { x: 0, y: 1080 },
              },
            },
          ],
          masks: [],
        },
      },
    },
  };
  // 操作画面の枠の受け側は、作品から窓をたどって届く。
  const output = await perform(
    page,
    `${quarters()}
const forged = ${JSON.stringify(forged)};
setInterval(() => {
  for (let index = 0; index < top.length; index += 1) {
    try {
      top[index].postMessage(forged, "*");
      top[index].dispatchEvent(new MessageEvent("message", {
        data: forged, origin: ${JSON.stringify(CAST_ORIGIN)}, source: top,
      }));
      top[index].document.body.dataset.reached = "true";
    } catch {}
  }
  top.postMessage(forged, "*");
}, 50);`
  );
  await shrinkToRight(page);
  await expectColors(output, RIGHT_HALF, SHRUNK);

  const receiverIn = (window: Page) =>
    window.frames().find((frame) => frame.url().includes("/receiver/"))!;
  await expect(receiverIn(page).locator("body")).toHaveAttribute(
    "data-reached",
    "true"
  );
  // 出力窓の受け側は作品からたどれないが、届いたとしても受け付けない。
  await receiverIn(output).evaluate(
    ([data, origin]) => {
      window.postMessage(data, "*");
      window.dispatchEvent(
        new MessageEvent("message", {
          data,
          origin,
          source: window.parent.opener as Window,
        })
      );
    },
    [forged, CAST_ORIGIN] as const
  );
  await page.waitForTimeout(500);
  await expectColors(output, RIGHT_HALF, SHRUNK);
  const box = (await tool(page, "box").boundingBox())!;
  const { width, height } = page.viewportSize()!;
  await expectColors(
    page,
    [[(box.x + box.width / 4) / width, (box.y + box.height / 4) / height]],
    [BLACK]
  );

  // 数値の欄にいても、すぐ黒にできる。
  await expect(tool(page, "point-y")).toBeFocused();
  await page.keyboard.press("b");
  await expectColors(output, RIGHT_HALF, Array(6).fill(BLACK));
  await page.keyboard.press("b");
  await expectColors(output, RIGHT_HALF, SHRUNK);
  const closed = output.waitForEvent("close");
  await page.locator('[data-control="end"]').click();
  await closed;
});

test("数値を打っている間に作品が読み込み直されても、打った値は消えない (#1398)", async ({
  page,
}) => {
  const output = await perform(page, quarters());
  await expectColors(output, CORNERS, WHOLE);
  await point(page, "左上").focus();
  await tool(page, "point-x").fill("960");
  const source = await output.locator("iframe").getAttribute("src");
  // 欄から離れずに、映し直す。
  await page
    .locator('[data-control="start"]')
    .evaluate((button: HTMLElement) => button.click());
  await expect(output.locator("iframe")).not.toHaveAttribute("src", source!);
  await expect(tool(page, "point-x")).toHaveValue("960");
  await tool(page, "point-x").press("Enter");
  await expectColors(output, [LEFT_TOP, RIGHT_BOTTOM], [BLACK, YELLOW]);
});

test("暗転・差し替え・読み込み直し・開き直しの後も、合わせた形で映す", async ({
  page,
}) => {
  const output = await perform(page, quarters());
  await shrinkToRight(page);
  await expectColors(output, RIGHT_HALF, SHRUNK);

  await page.locator('[data-control="blackout"]').click();
  await expectColors(output, [RIGHT_TOP], [BLACK]);
  // 黒にしている間に合わせた分も、黒を解くと効いている。
  await movePoint(page, "左下", 960, 540);
  await movePoint(page, "右下", 1920, 540);
  await page.locator('[data-control="blackout"]').click();
  const upperRight = [LEFT_TOP, RIGHT_BOTTOM, [0.6, 0.1], [0.9, 0.4]] as const;
  await expectColors(output, upperRight, [BLACK, BLACK, RED, YELLOW]);

  await output.reload();
  await expectColors(output, upperRight, [BLACK, BLACK, RED, YELLOW]);

  const blue = await createWork(page, "青", "public", paint("rgb(0,0,255)"));
  await page.locator('[data-panel-toggle="works"]').click();
  await selectWork(page, blue);
  await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
  await page.locator('[data-control="start"]').click();
  await expectColors(output, upperRight, [BLACK, BLACK, BLUE, BLUE]);

  await output.close();
  await page.locator('[data-panel-toggle="output"]').click();
  const popup = page.waitForEvent("popup");
  // 閉じたことに気付くまでは「閉じる」のまま。
  await page.getByRole("button", { name: "出力 1を開く" }).click();
  await expectColors(await popup, upperRight, [BLACK, BLACK, BLUE, BLUE]);
});

test("並びが届くまでは黒。並びを知らない前の版の操作画面には全体を映す", async ({
  page,
}) => {
  const output = await perform(page, quarters());
  await expectColors(output, CORNERS, WHOLE);
  // 操作画面とつながっていない受け側に置き換える。
  const replace = (query: string) =>
    output.evaluate((search) => {
      const current = document.querySelector("iframe")!;
      const next = current.cloneNode() as HTMLIFrameElement;
      const url = new URL(current.src);
      url.search = search;
      next.src = url.href;
      return new Promise<void>((resolve) => {
        next.addEventListener("load", () => resolve());
        current.replaceWith(next);
      });
    }, query);
  await replace("?for=output");
  await output.waitForTimeout(500);
  await expectColors(output, CORNERS, Array(4).fill(BLACK));
  await replace("");
  await expectColors(output, CORNERS, WHOLE);
});

test("ステージのプロジェクタごとに出力を持ち、別々に合わせる", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "四色", "public", quarters());
  const stage = await createStage(page, "展示室", exhibition);
  await relayCastApi(page);
  await openConsole(page, stage);
  const count = page.locator('[data-part="output-count"]');
  await expect(count).toHaveText("0/3");

  await selectWork(page, id);
  const first = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(page.locator('[data-part="output-size"]')).toHaveText([
    "天井・左前 · 1920×1080",
    "天井・右前 · 1920×1080",
    "天井・真上 (床用) · 1280×800",
  ]);
  // 作品を読み込んでいる最中に窓を開くと、Playwright が窓へつなぐ間に作品のプロセスごと止まることが
  // ある (つながない素の Chrome では起きない)。
  await expect(page.locator('[data-part="output-state"]').first()).toHaveText(
    "映しています"
  );
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "出力 2を開く" }).click();
  const second = await popup;
  await expect(count).toHaveText("2/3");

  await page.locator('[data-panel-toggle="mapping"]').click();
  await tool(page, "output").selectOption("1");
  await shrinkToRight(page);
  await expectColors(second, RIGHT_HALF, SHRUNK);
  // 開いた窓は同じ所に重なる。隠れた窓は描かないので、前に出してから見る。
  await first.bringToFront();
  await expectColors(first, CORNERS, WHOLE);

  // 暗転と終了は、開いているすべての出力に効く。
  await page.keyboard.press("b");
  for (const output of [first, second]) {
    await expectColors(output, [RIGHT_TOP], [BLACK]);
  }
  const closed = Promise.all(
    [first, second].map((output) => output.waitForEvent("close"))
  );
  await page.locator('[data-control="end"]').click();
  await closed;
  await expect(count).toHaveText("0/3");
});

test("保存した形は、開き直しても差し替えても同じ。ほかの人が触ると複製になる", async ({
  page,
  browser,
}) => {
  // 開き直しと 2 人目を含み、1 台で動かしても 18 秒かかる。並べて動かす CI では 30 秒を超える。
  test.setTimeout(60_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const blue = await createWork(page, "青", "public", paint("rgb(0,0,255)"));
  const scene = { ...exhibition, projectors: [exhibition.projectors[0]!] };
  const stage = await createStage(page, "展示室", scene);
  const stageNow = async () =>
    (await page.request.get(`${WEB_ORIGIN}/api/stages/${stage}`)).json();
  const before = await stageNow();
  await relayCastApi(page);
  await openConsole(page, stage);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("展示室");
  // 開いただけでは作らない。
  await expect(tool(page, "save-state")).toBeHidden();

  await shrinkToRight(page);
  await expectKept(page);
  expect(new URL(page.url()).searchParams.has("mapping")).toBe(true);
  const shared = page.url();
  await openMappingSettings(page);
  // 空の名前では残らず、直す欄が見える。
  await tool(page, "save-name").fill("");
  await expect(status(page)).toHaveAttribute("data-save-state", "dirty");
  await expect(tool(page, "save-name")).toHaveAttribute("aria-invalid", "true");
  await tool(page, "save-name").fill("正面の壁");
  await expectKept(page);

  // 複製すると、元の形を残して別のものになる。
  await tool(page, "duplicate").click();
  await expect(tool(page, "save-title")).toHaveText("正面の壁 のコピー");
  expect(page.url()).not.toBe(shared);
  await movePoint(page, "右上", 1500, 0);
  await expectKept(page);
  await tool(page, "save-list").selectOption({ label: "正面の壁" });
  await expect(tool(page, "save-title")).toHaveText("正面の壁");
  expect(page.url()).toBe(shared);
  await point(page, "右上").focus();
  await expect(tool(page, "point-x")).toHaveValue("1920");
  await setNumber(page, "point-x", 1900);
  await setNumber(page, "point-x", 1920);
  await expectKept(page);

  // ステージだけを指して開き直すと、最後に保存した形が開く。
  await openConsole(page, stage);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("正面の壁");
  await page.locator('[data-panel-toggle="works"]').click();
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await expectColors(output, RIGHT_HALF, SHRUNK);
  await selectWork(page, blue);
  await expect(page.locator('[data-part="selected-title"]')).toHaveText("青");
  await page.locator('[data-control="start"]').click();
  await expectColors(output, RIGHT_HALF, [
    BLACK,
    BLACK,
    ...Array<string>(4).fill(BLUE),
  ]);

  // ほかの人は URL から同じ形を開き、変えた形は自分のものとして残る。
  const context = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "ja-JP",
  });
  try {
    const other = await context.newPage();
    await other.goto("/edit");
    await loginAsSecondViewer(other);
    await relayCastApi(other);
    await other.goto(shared);
    await fitsReady(other);
    await other.locator('[data-panel-toggle="mapping"]').click();
    await openMappingSettings(other);
    await expect(tool(other, "save-name")).toHaveValue("正面の壁");
    await point(other, "左上").focus();
    await expect(tool(other, "point-x")).toHaveValue("960");
    await expect(tool(other, "duplicate")).toBeHidden();
    await setNumber(other, "point-x", 480);
    await expectKept(other);
    await expect(tool(other, "save-notice")).toContainText(
      "自分用に複製しました"
    );
    expect(other.url()).not.toBe(shared);
  } finally {
    await context.close();
  }

  // 持ち主の形も、ステージも変わっていない。
  await page.locator('[data-control="end"]').click();
  await page.goto(shared);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("正面の壁");
  await point(page, "左上").focus();
  await expect(tool(page, "point-x")).toHaveValue("960");
  expect(await stageNow()).toEqual(before);

  // 合わせた後にプロジェクタの解像度が変わったら、知らせて元の形から始める。
  const resized = {
    ...scene,
    projectors: [{ ...scene.projectors[0]!, width: 1280, height: 800 }],
  };
  const updated = await page.request.put(`${WEB_ORIGIN}/api/stages/${stage}`, {
    headers: { Origin: WEB_ORIGIN },
    data: {
      name: "展示室",
      visibility: "unlisted",
      scene: resized,
      revision: 1,
    },
  });
  expect(updated.ok()).toBe(true);
  await page.reload();
  await fitsReady(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-notice")).toContainText(
    "1 台の出力を元の形に戻しました"
  );
  await point(page, "左上").focus();
  await expect(tool(page, "point-x")).toHaveValue("0");
  // 見ただけでは書き換えず、このまま使うと決めたら知らせが消える。
  await page.getByRole("button", { name: "このまま使う" }).click();
  await expect(tool(page, "save-notice")).toBeHidden();
  await expectKept(page);
  await page.reload();
  await fitsReady(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("正面の壁");
  await expect(tool(page, "save-notice")).toBeHidden();
});

test("別の画面で変わった形は上書きせず、読み直すか複製するかを選ぶ。つながらない間の変更は、戻ると残る (#1495)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const scene = { ...exhibition, projectors: [exhibition.projectors[0]!] };
  const stage = await createStage(page, "展示室", scene);
  await relayCastApi(page);
  await openConsole(page, stage);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("展示室");
  const moveTo = async (window: Page, x: number) => {
    await point(window, "左上").focus();
    await setNumber(window, "point-x", x);
  };
  await moveTo(page, 100);
  await expectKept(page);

  const other = await page.context().newPage();
  await relayCastApi(other);
  await other.goto(page.url());
  await fitsReady(other);
  await other.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(other, "save-title")).toHaveText("展示室");
  await moveTo(other, 200);
  await expectKept(other);

  // 先に変わっていたら送らない。読み直すと、別の画面の形になる。
  await moveTo(page, 300);
  await expect(tool(page, "save-notice")).toContainText(
    "別の画面で変更されました"
  );
  await expect(status(page)).toHaveAttribute("data-save-state", "failed");
  await page.getByRole("button", { name: "読み直す" }).click();
  await expect(tool(page, "save-notice")).toBeHidden();
  await point(page, "左上").focus();
  await expect(tool(page, "point-x")).toHaveValue("200");

  // 複製すると、両方の形が残る。
  await moveTo(page, 400);
  await expectKept(page);
  await moveTo(other, 500);
  await tool(other, "save-notice")
    .getByRole("button", { name: "複製する" })
    .click();
  await expect(tool(other, "save-title")).toHaveText("展示室 のコピー");
  await expect(tool(other, "save-notice")).toBeHidden();
  await expect(tool(other, "save-list").locator("option")).toHaveCount(2);
  await other.close();

  // 返事だけが届かなかった保存を、別の画面の変更と取り違えない。
  const path = "**/api/cast/mappings/**";
  await page.route(path, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await page.request.fetch(route.request().url(), {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: CAST_ORIGIN },
      data: route.request().postDataBuffer()!,
    });
    await route.abort();
  });
  await moveTo(page, 600);
  await expect(status(page)).toHaveAttribute("data-save-state", "failed");
  await moveTo(page, 700);
  await page.unroute(path);
  await expectKept(page);
  await expect(tool(page, "save-notice")).toBeHidden();
  await page.reload();
  await fitsReady(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("展示室");
  await point(page, "左上").focus();
  await expect(tool(page, "point-x")).toHaveValue("700");
});

test("保存した形を読み終えるまでは触れず、別のマッピングを増やさない (#1557)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await createStage(page, "展示室", {
    ...exhibition,
    projectors: [exhibition.projectors[0]!],
  });
  let hold = Promise.resolve();
  await relayCastApi(page, (request) =>
    /\/api\/cast\/mappings\?/.test(request.url()) ? hold : Promise.resolve()
  );
  await openConsole(page, stage);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await movePoint(page, "左上", 100, 0);
  await expectKept(page);

  let release = () => {};
  hold = new Promise((done) => (release = done));
  await page.reload();
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(tool(page, "save-title")).toHaveText("展示室");
  await expect(tool(page, "output-tools")).toHaveJSProperty("inert", true);
  await expect(tool(page, "saves")).toHaveJSProperty("inert", true);
  release();
  await fitsReady(page);
  await point(page, "左上").focus();
  await expect(tool(page, "point-x")).toHaveValue("100");
  await setNumber(page, "point-x", 200);
  await expectKept(page);
  await expect(tool(page, "save-list").locator("option")).toHaveCount(1);

  // ステージを開けなくても、手で合わせられる。
  await openConsole(page, "none");
  await expect(page.locator("#cast-stage")).toContainText("見つかりません");
});

test("開き直した後でも前の状態に戻せて、戻したこともやり直せる (#1535)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await createStage(page, "展示室", {
    ...exhibition,
    projectors: [exhibition.projectors[0]!],
  });
  await relayCastApi(page);
  const open = async () => {
    await openConsole(page, stage);
    await page.locator('[data-panel-toggle="mapping"]').click();
  };
  const left = async (): Promise<string> => {
    await point(page, "左上").focus();
    return tool(page, "point-x").inputValue();
  };
  await open();
  await movePoint(page, "左上", 100, 0);
  await expectKept(page);
  const kept = tool(page, "kept-list");
  const versions = kept.locator("option:not([value=''])");
  await openMappingSettings(page);
  // 上書きしたことが無ければ、戻す先も無い。
  await expect(kept).toBeHidden();

  // 次の日に開いて崩す。合わせ終えた 100 が残っている。
  await open();
  await movePoint(page, "左上", 700, 0);
  await expectKept(page);
  await open();
  expect(await left()).toBe("700");
  await openMappingSettings(page);
  await expect(versions).toHaveCount(1);
  await kept.selectOption({ index: 1 });
  await expect.poll(left).toBe("100");
  await expectKept(page);

  // 戻す前の 700 も控えに入るので、やり直せる。
  await expect(versions).toHaveCount(2);
  await open();
  expect(await left()).toBe("100");
  await openMappingSettings(page);
  await kept.selectOption({ index: 1 });
  await expect.poll(left).toBe("700");
  await expectKept(page);
});

test("作品を映さなくても、出力の番号と上向きの矢印を映して画面を見分けられる (#1373)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const display = {
    code: "DP1",
    name: "縦の画面",
    kind: "display" as const,
    params: { w: 0.7, h: 1.24 },
    pos: [0, 1, 0] as [number, number, number],
    pixels: [1080, 1920] as [number, number],
  };
  const stage = await createStage(page, "画面だけの展示", {
    seat: [0, 0, 2],
    solids: [display, { ...display, code: "DP2", name: "右の画面" }],
    projectors: [],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator('[data-part="output-count"]')).toHaveText("0/2");
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(page.locator('[data-part="output-size"]')).toHaveText([
    "縦の画面 · 1080×1920",
    "右の画面 · 1080×1920",
  ]);
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "出力 2を開く" }).click();
  const output = await popup;
  await output.setViewportSize({ width: 540, height: 960 });
  await openPanel(page, "check");
  const mark = page.getByLabel("出力の番号を映す");
  await mark.check();
  await expect(output.locator(".cast-mark")).toHaveAttribute("width", "1080");
  // 四隅は明るく、辺の中ほどは暗い。矢印は上半分にだけある。
  const near: Spot[] = [
    [0.004, 0.002],
    [0.996, 0.002],
    [0.996, 0.998],
    [0.004, 0.998],
  ];
  await expectColors(output, near, Array(4).fill("255,255,255"));
  const arrow: Spot[] = [
    [0.5, 0.36],
    [0.5, 0.7],
    [0.004, 0.5],
  ];
  await expectColors(output, arrow, ["255,255,255", BLACK, BLACK]);
  // 印を出したまま暗くでき、消すと元の黒に戻る。
  await page.keyboard.press("b");
  await expectColors(output, near, Array(4).fill(BLACK));
  await page.keyboard.press("b");
  await expectColors(output, near, Array(4).fill("255,255,255"));
  await mark.uncheck();
  await expect(output.locator(".cast-mark")).toHaveCount(0);
  await expectColors(output, near, Array(4).fill(BLACK));
});

type At = readonly [number, number, number];

/** 位置と狙いだけで決まるカメラで、点が画面のどこに見えるか。製品の式とは別に、向きの外積から求める。 */
function seenFrom(pos: At, target: At, throwRatio: number, at: At): Spot {
  const sub = (a: At, b: At): At => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: At, b: At) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: At, b: At): At => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const unit = (a: At): At => {
    const n = Math.hypot(...a);
    return [a[0] / n, a[1] / n, a[2] / n];
  };
  const front = unit(sub(target, pos));
  const right = unit(cross(front, [0, 1, 0]));
  const up = cross(right, front);
  const to = sub(at, pos);
  const far = dot(to, front);
  return [
    0.5 + (throwRatio * dot(to, right)) / far,
    0.5 - (throwRatio * 16 * dot(to, up)) / far / 9,
  ];
}

test("面に配った作品は、斜めから映しても面の上で歪まず、手前の物の影になる所は暗い (#1393)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const lens = {
    pos: [3, 2.2, 3.2] as [number, number, number],
    target: [0, 1.2, 0] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 0.9,
    mount: "斜め",
    code: "P1",
  };
  const flat = {
    kind: "plane" as const,
    params: { w: 4, h: 2.4 },
    pos: [0, 1.2, 0] as [number, number, number],
  };
  const scene: StageScene = {
    seat: [0, 0, 4],
    solids: [
      { ...flat, code: "W", name: "壁" },
      {
        code: "B",
        name: "手前の箱",
        kind: "box" as const,
        params: { w: 0.4, h: 0.4, d: 0.4 },
        pos: [1.49, 1.17, 1] as [number, number, number],
      },
      {
        code: "DP1",
        name: "画面",
        kind: "display" as const,
        params: { w: 1.6, h: 0.9 },
        pos: [-6, 1, 0] as [number, number, number],
        rot: [0, 40, 0] as [number, number, number],
        pixels: [1920, 1080] as [number, number],
      },
    ],
    projectors: [lens],
  };
  const stage = await createStage(page, "斜めの壁", scene);
  const canvas = { width: 1920, height: 1080 };
  const corners = (w: number, h: number) => ({
    topLeft: { x: -w / 2, y: -h / 2 },
    topRight: { x: w / 2, y: -h / 2 },
    bottomRight: { x: w / 2, y: h / 2 },
    bottomLeft: { x: -w / 2, y: h / 2 },
  });
  const source = { x: 0, y: 0, ...canvas };
  const full = {
    topLeft: { x: 0, y: 0 },
    topRight: { x: 1920, y: 0 },
    bottomRight: { x: 1920, y: 1080 },
    bottomLeft: { x: 0, y: 1080 },
  };
  const mapping = (change: object) => ({
    version: 3,
    canvas,
    fit: "contain",
    outputs: ["P1", "DP1"].map((code) => ({
      code,
      size: canvas,
      faces: [{ source, quad: full }],
      masks: [],
      ...(code === "P1" ? change : {}),
    })),
    placements: [
      { surface: "W", source, area: corners(3.2, 1.8) },
      { surface: "DP1", source, area: corners(1.6, 0.9) },
    ],
  });
  const headers = { Origin: CAST_ORIGIN, "Sec-Fetch-Site": "same-site" };
  const input = (change: object, stageVersion = 1) => ({
    name: "斜め",
    stageVersion,
    stageShapeVersion: 1,
    mapping: mapping(change),
  });
  const api = `${WEB_ORIGIN}/api/cast/mappings`;
  const created = await page.request.post(`${api}?stage=${stage}`, {
    headers,
    data: input({}),
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };

  /** 壁の上の点 (中央から右と上へ、m) と、そこに見えるはずの色。 */
  const onWall: [number, number, string][] = [
    [-0.08, 0.08, RED],
    [0.08, 0.08, GREEN],
    [-0.08, -0.08, BLUE],
    [0.08, -0.08, YELLOW],
    [-1.5, 0.8, RED],
    [1.5, 0.8, GREEN],
    [-1.5, -0.8, BLUE],
    // 作品を置いた範囲の外。
    [-1.7, 0, BLACK],
    [0, 1, BLACK],
  ];
  const spotsFrom = (pos: At): Spot[] => [
    ...onWall.map(([x, y]) =>
      seenFrom(pos, lens.target, lens.throwRatio, [x, 1.2 + y, 0])
    ),
    // 手前の箱は配る先ではないので、何も当てない。最初の位置からは、後ろに作品の緑と黄がある。
    seenFrom(pos, lens.target, lens.throwRatio, [1.49, 1.17, 1]),
  ];
  const colors = [...onWall.map(([, , color]) => color), BLACK];

  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const first = await startInNewOutput(page);
  await expectColors(first, spotsFrom(lens.pos), colors);

  // ディスプレイには、画面に置いた絵がそのまま出る。
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(page.locator('[data-part="output-state"]').first()).toHaveText(
    "映しています"
  );
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "出力 2を開く" }).click();
  await expectColors(await popup, CORNERS, WHOLE);
  await page.locator('[data-control="end"]').click();

  // 補正は計算した絵の全体を動かし、マスクはその後に出力の上で塗る。
  const half = {
    topLeft: { x: 0, y: 0 },
    topRight: { x: 960, y: 0 },
    bottomRight: { x: 960, y: 540 },
    bottomLeft: { x: 0, y: 540 },
  };
  const [red] = spotsFrom(lens.pos) as [Spot];
  const [mx, my] = [red[0] * 960, red[1] * 540];
  const mask = [
    { x: mx - 6, y: my - 6 },
    { x: mx + 6, y: my - 6 },
    { x: mx + 6, y: my + 6 },
    { x: mx - 6, y: my + 6 },
  ];
  const fixed = await page.request.put(`${api}/${id}`, {
    headers,
    data: { ...input({ correction: half, masks: [mask] }), revision: 1 },
  });
  expect(fixed.ok()).toBe(true);
  await openConsole(page, stage);
  await selectWork(page, work);
  await expectColors(
    await startInNewOutput(page),
    [
      ...spotsFrom(lens.pos).map(([x, y]): Spot => [x / 2, y / 2]),
      RIGHT_BOTTOM,
    ],
    [BLACK, ...colors.slice(1), BLACK]
  );
  await page.locator('[data-control="end"]').click();

  // プロジェクタを動かしても、同じ配置のまま壁の同じ所に映る。
  const undone = await page.request.put(`${api}/${id}`, {
    headers,
    data: { ...input({}), revision: 2 },
  });
  expect(undone.ok()).toBe(true);
  const pos = [-2.6, 1.6, 3.4] as [number, number, number];
  const updated = await page.request.put(`${WEB_ORIGIN}/api/stages/${stage}`, {
    headers: { Origin: WEB_ORIGIN },
    data: {
      name: "斜めの壁",
      visibility: "unlisted",
      scene: { ...scene, projectors: [{ ...lens, pos }] },
      revision: 1,
    },
  });
  expect(updated.ok()).toBe(true);
  await openConsole(page, stage);
  await selectWork(page, work);
  await expectColors(await startInNewOutput(page), spotsFrom(pos), colors);
});

test("会場の絵で壁を選んで作品を配り、切り出し・移動・元に戻すが出力窓に出て、保存できる (#1398)", async ({
  page,
}) => {
  // GPU の無い runner では、描画に追われて操作 1 つに 0.5 秒かかる。
  test.setTimeout(60_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const lens = {
    pos: [0, 1.2, 4] as [number, number, number],
    target: [0, 1.2, 0] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 1,
    mount: "正面",
    code: "P1",
  };
  // 16:9 の壁が、出力のちょうど全体に映る。
  const stage = await createStage(page, "正面の壁", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 4, h: 2.25 },
        pos: [0, 1.2, 0],
      },
      {
        code: "B",
        name: "箱",
        kind: "box",
        params: { w: 0.5, h: 0.5, d: 0.5 },
        pos: [4, 0.25, 0],
      },
    ],
    projectors: [lens],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator("#cast-stage")).toContainText("正面の壁");
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await expectColors(output, CORNERS, WHOLE);

  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  // 配るまでは、会場に何も映さない。
  await expectColors(output, CORNERS, Array(4).fill(BLACK));
  await expect(part("loading")).toBeHidden();

  // 絵の中央には壁がある。
  await part("venue-lines").click();
  await expect(part("name")).toHaveText("壁");
  await part("place").click();
  await expectColors(output, CORNERS, WHOLE);
  const wall = surfaceRow(page, "壁");
  await expect(wall).toHaveAttribute("data-selected", "");
  // 操作画面の 3 つの絵にも、同じ作品が出る。
  for (const name of ["venue", "art", "front"]) {
    await part(`${name}-picture`).scrollIntoViewIfNeeded();
    const box = (await part(`${name}-picture`).boundingBox())!;
    const { width, height } = page.viewportSize()!;
    // 会場の絵は斜めから見るので、壁の枠の中で左上と右下に寄った所を見る。
    let near: (readonly [number, number])[] = [
      [box.width * 0.4, box.height * 0.4],
      [box.width * 0.6, box.height * 0.6],
    ];
    if (name === "venue") {
      const frame = await part("venue-lines")
        .locator("polygon")
        .first()
        .getAttribute("points");
      const [a, , c] = frame!
        .split(" ")
        .map((pair) => pair.split(",").map(Number));
      near = [0.25, 0.75].map((k) => [
        a![0]! + (c![0]! - a![0]!) * k,
        a![1]! + (c![1]! - a![1]!) * k,
      ]);
    }
    await expectColors(
      page,
      near.map(([x, y]) => [(box.x + x) / width, (box.y + y) / height]),
      [RED, YELLOW]
    );
  }
  const number = (kind: string, key: string) =>
    page.locator(`[data-number="${kind}"][data-key="${key}"]`);
  const set = async (kind: string, key: string, value: string) => {
    await number(kind, key).fill(value);
    await number(kind, key).press("Enter");
  };
  // 右半分だけを切り出す。面の上の位置は変わらない。
  await page.locator("summary", { hasText: "作品の範囲" }).click();
  await set("source", "x", "960");
  await expect(number("source", "width")).toHaveValue("960");
  await expect(number("area", "width")).toHaveValue("4");
  await expectColors(output, CORNERS, [GREEN, GREEN, YELLOW, YELLOW]);
  // 面の上で半分の大きさにして、右へ寄せる。
  await set("area", "width", "2");
  await set("area", "x", "1");
  await expectColors(output, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);

  // 面の絵の枠を、左へ 2 m ぶんドラッグする。1 回で戻る。
  const front = (await part("front").boundingBox())!;
  const at = (x: number) => front.x + front.width * x;
  const middle = front.y + front.height / 2;
  await page.mouse.move(at(0.75), middle);
  await page.mouse.down();
  await page.mouse.move(at(0.25), middle, { steps: 6 });
  await page.mouse.up();
  await expectColors(output, CORNERS, [GREEN, BLACK, YELLOW, BLACK]);
  await page.keyboard.press("Control+z");
  await expect(number("area", "x")).toHaveValue("1");
  await expectColors(output, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);
  await page.keyboard.press("ArrowLeft");
  await expect(number("area", "x")).toHaveValue("0.99");
  await tool(page, "undo").click();

  // 隠すと、位置を残したまま出力窓から消える。ロックすると、引いても矢印キーでも動かない (#1427)。
  const hide = page.getByRole("button", { name: "壁を隠す" });
  const lock = page.getByRole("button", { name: "壁をロック" });
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expectColors(output, CORNERS, Array(4).fill(BLACK));
  await hide.click();
  await lock.click();
  await expect(part("lock-note")).toBeVisible();
  await expect(part("front-handles")).toBeHidden();
  await expect(number("area", "x")).toBeDisabled();
  await page.mouse.move(at(0.75), middle);
  await page.mouse.down();
  await page.mouse.move(at(0.25), middle, { steps: 2 });
  await page.mouse.up();
  await page.keyboard.press("ArrowLeft");
  await expect(number("area", "x")).toHaveValue("1");
  await expectColors(output, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);

  // 見回しても、出力の絵は変わらない。
  const venue = (await part("venue").boundingBox())!;
  const lines = part("venue-lines").locator("polygon").first();
  const before = await lines.getAttribute("points");
  await page.mouse.move(venue.x + 100, venue.y + 100);
  await page.mouse.down();
  await page.mouse.move(venue.x + 220, venue.y + 140, { steps: 5 });
  await page.mouse.up();
  await expect(lines).not.toHaveAttribute("points", before!);
  await expect(part("name")).toHaveText("壁");
  await expectColors(output, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);

  // 出力の補正は、計算した絵の全体を動かす。
  await openPanel(page, "output");
  await expect(tool(page, "add-face")).toBeHidden();
  await movePoint(page, "左下", 0, 540);
  await movePoint(page, "右下", 1920, 540);
  await expectColors(output, CORNERS, [BLACK, YELLOW, BLACK, BLACK]);
  await tool(page, "reset").click();
  await expectColors(output, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);

  await expectKept(page);
  await page.locator('[data-control="end"]').click();
  await openConsole(page, stage);
  await selectWork(page, work);
  const again = await startInNewOutput(page);
  await expectColors(again, CORNERS, [BLACK, GREEN, BLACK, YELLOW]);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await expect(page.locator('[data-way="surface"]')).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(lock).toHaveAttribute("aria-pressed", "true");
  // 手で置く形に戻すと、配る前の絵に戻る。
  await mapBy(page, "hand");
  await expectColors(again, CORNERS, WHOLE);
});

test("視点を決めて壁と箱へまとめて配ると、視点から見て絵がつながり、1 回で戻る (#1400)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const stage = await createStage(page, "壁と箱", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 6, h: 4 },
        pos: [0, 1.2, 0],
      },
      {
        code: "B",
        name: "箱",
        kind: "box",
        params: { w: 1, h: 1, d: 1 },
        pos: [0, 1.2, 0.8],
      },
    ],
    projectors: [
      {
        pos: [0, 1.2, 4],
        target: [0, 1.2, 0],
        width: 1920,
        height: 1080,
        throwRatio: 1,
        mount: "正面",
        code: "P1",
      },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator("#cast-stage")).toContainText("壁と箱");
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expectColors(output, CORNERS, Array(4).fill(BLACK));

  await part("spread").click();
  await part("spread-from").selectOption({ label: "正面" });
  const onto = part("spread-onto");
  await expect(onto.locator('[aria-pressed="true"]')).toHaveCount(2);
  // 決めている間は、出力を変えない。
  await expectColors(output, CORNERS, Array(4).fill(BLACK));
  await part("spread-apply").click();
  // 箱の上と壁の上で、プロジェクタから見た絵がつながる。
  const onBox = [
    [0.45, 0.42],
    [0.55, 0.42],
    [0.45, 0.58],
    [0.55, 0.58],
  ] as [number, number][];
  await expectColors(
    output,
    [...CORNERS, ...onBox],
    [...WHOLE, RED, GREEN, BLUE, YELLOW]
  );
  // 配った後に見回しても、出力は変わらない。
  const venue = (await part("venue").boundingBox())!;
  await page.mouse.move(venue.x + 60, venue.y + 60);
  await page.mouse.down();
  await page.mouse.move(venue.x + 200, venue.y + 90, { steps: 4 });
  await page.mouse.up();
  await expectColors(output, onBox, [RED, GREEN, BLUE, YELLOW]);

  await tool(page, "undo").click();
  await expectColors(output, CORNERS, Array(4).fill(BLACK));

  // 箱の面を外すと、箱には映らず、壁の絵は変わらない。
  await part("spread").click();
  await part("spread-from").selectOption({ label: "正面" });
  await part("venue-lines").click();
  await expect(onto.locator('[aria-pressed="true"]')).toHaveText(["壁"]);
  // 枠を半分の大きさにして、右へ動かす。
  const size = part("spread-size");
  await size.fill(String(Math.round(Number(await size.inputValue()) / 2)));
  const frame = (await part("venue-lines")
    .locator('[data-kind="frame"]')
    .boundingBox())!;
  const from = [frame.x + 20, frame.y + 20] as const;
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + frame.width / 2, from[1], { steps: 5 });
  await page.mouse.up();
  await part("spread-apply").click();
  await expectColors(
    output,
    [
      [0.25, 0.4],
      [0.45, 0.42],
      [0.7, 0.35],
      [0.9, 0.35],
      [0.7, 0.65],
      [0.9, 0.65],
    ],
    [BLACK, BLACK, RED, GREEN, BLUE, YELLOW]
  );
});

test("作品を映すまで、操作画面の会場にだけ、出力の色の柄を出す (#1630)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "赤", "public", paint("rgb(255, 0, 0)"));
  const stage = await createStage(page, "展示室", exhibition);
  await relayCastApi(page);
  await openConsole(page, stage);

  const pattern = page.locator('[data-part="venue-pattern"]');
  await expect(pattern).toBeVisible();
  /** 出力 1 の色 (緑がかった青) の割合。 */
  const toned = async () => {
    const { data } = await sharp(await pattern.screenshot())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let n = 0;
    for (let i = 0; i < data.length; i += 3)
      if (data[i + 1]! > data[i]! * 1.25 && data[i + 2]! > data[i]! * 1.1) n++;
    return (n * 3) / data.length;
  };
  await expect.poll(toned).toBeGreaterThan(0.02);

  // サンプルの映像に替えられる (#1633)。
  const samples = page.getByLabel("サンプルの映像");
  const looks = async () => (await pattern.screenshot()).toString("base64");
  const first = await looks();
  await samples.selectOption({ label: "色の帯" });
  await expect(pattern).toHaveAttribute("data-picture", "bars");
  await expect.poll(looks).not.toBe(first);

  // 会場に映る窓は、作品を映すまで黒のまま。
  await openPanel(page, "output");
  const popup = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: /を開く$/ })
    .first()
    .click();
  const output = await popup;
  await expect(pattern).toBeVisible();
  await expectColors(output, CORNERS, Array<string>(4).fill(BLACK));

  // 映すと、柄は消える。
  await openPanel(page, "works");
  await selectWork(page, work);
  await page.locator('[data-control="start"]').click();
  await expect(page.locator('[data-part="state"]')).toHaveText("映しています");
  await expect(pattern).toHaveCount(0);
  await expect(samples).toBeHidden();
  await page.locator('[data-control="end"]').click();
  await expect(pattern).toHaveAttribute("data-picture", "bars");
});

test("作品・面・会場のパネルは大きさを変えて最小化でき、次に開いたときも残る (#1402)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const stage = await createStage(page, "展示室", exhibition);
  await relayCastApi(page);
  const open = async () => {
    await openConsole(page, stage);
    await expect(page.locator("#cast-stage")).toContainText("展示室");
    await selectWork(page, work);
    await startInNewOutput(page);
    await page.locator('[data-panel-toggle="mapping"]').click();
    await mapBy(page, "surface");
  };
  await open();
  const pane = (name: string) => page.locator(`[data-pane="${name}"]`);
  const head = (name: string) => pane(name).locator(".pane-head");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  const width = async (name: string) =>
    Math.round((await pane(name).boundingBox())!.width);
  const gap = (index: number) => page.locator("[data-gap]").nth(index);

  // 横に 3 枚、同じ大きさで並ぶ。
  await expect(part("loading")).toBeHidden();
  const [art, front, venue] = [
    await width("art"),
    await width("front"),
    await width("venue"),
  ];
  expect(Math.abs(art - venue)).toBeLessThan(3);
  // 作品と会場の境目を引くと、会場の大きさは変わらない。
  const line = (await gap(0).boundingBox())!;
  await page.mouse.move(line.x, line.y + 200);
  await page.mouse.down();
  await page.mouse.move(line.x - 120, line.y + 200, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => width("art")).toBeLessThan(art - 100);
  expect(await width("front")).toBeGreaterThan(front + 100);
  expect(Math.abs((await width("venue")) - venue)).toBeLessThan(3);
  const narrowed = await width("art");
  await gap(0).press("ArrowRight");
  await expect.poll(() => width("art")).toBeGreaterThan(narrowed + 10);

  // 会場を最小化すると、絵も止まり、残りが広がる。
  await expect(part("venue-picture").locator("iframe")).toHaveCount(1);
  await head("venue").click();
  await expect(head("venue")).toHaveAttribute("aria-expanded", "false");
  await expect(part("venue-picture").locator("iframe")).toHaveCount(0);
  await expect.poll(() => width("venue")).toBeLessThan(50);
  // 会場が見えなくても、面を一覧で選んで置ける。
  await pickSurface(page, "奥の壁");
  await part("place").click();
  await expect(part("front-picture").locator("iframe")).toHaveCount(1);
  // 最後の 1 枚は残る。
  await head("art").click();
  await expect(head("front")).toBeDisabled();
  await head("art").click();
  const kept = await width("art");

  await page.locator('[data-control="end"]').click();
  await open();
  await expect(head("venue")).toHaveAttribute("aria-expanded", "false");
  expect(Math.abs((await width("art")) - kept)).toBeLessThan(3);
  // 視点を決めるときは、会場を開く。
  await part("spread").click();
  await expect(head("venue")).toHaveAttribute("aria-expanded", "true");
  await expect(part("venue-picture").locator("iframe")).toHaveCount(1);

  // エディタと並べた幅では、縦に積む。
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(part("panes")).toHaveAttribute("data-stacked", "");
  await expect.poll(() => width("art")).toBe(await width("venue"));
});

test("模擬投影では、光の届く所にだけ、補正とマスクを掛けた出力の絵が映る (#1404)", async ({
  page,
}) => {
  // GPU の無い runner では、描画に追われて操作 1 つに 0.5 秒かかる。
  test.setTimeout(60_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const stage = await createStage(page, "壁と箱", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 6, h: 4 },
        pos: [0, 1.2, 0],
      },
      {
        code: "B",
        name: "箱",
        kind: "box",
        params: { w: 1, h: 1, d: 1 },
        pos: [0, 1.2, 0.8],
      },
    ],
    // 壁の中央の 4 m × 2.25 m を照らす。
    projectors: [
      {
        pos: [0, 1.2, 4],
        target: [0, 1.2, 0],
        width: 1920,
        height: 1080,
        throwRatio: 1,
        mount: "正面",
        code: "P1",
      },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator("#cast-stage")).toContainText("壁と箱");
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expect(part("loading")).toBeHidden();
  await pickSurface(page, "壁");
  await part("place").click();
  await part("fill").click();
  await onlyVenue(page);

  /** 壁の上の点 (中央から右と下へ m) が、操作画面で何色に見えるか。 */
  const onWall = async (points: readonly [number, number][]) => {
    const box = (await part("venue-lines").boundingBox())!;
    const { width, height } = page.viewportSize()!;
    const outline = await part("venue-lines")
      .locator('[data-kind="surface"]')
      .getAttribute("points");
    const [topLeft, topRight, bottomRight, bottomLeft] = outline!
      .split(" ")
      .map((pair) => pair.split(",").map(Number))
      .map(([x, y]) => ({ x: x!, y: y! }));
    const place = quadHomography({
      topLeft: topLeft!,
      topRight: topRight!,
      bottomRight: bottomRight!,
      bottomLeft: bottomLeft!,
    })!;
    const colors = await shownColors(
      page,
      points.map(([x, y]) => {
        const at = transformPoint(place, { x: x / 6 + 0.5, y: y / 4 + 0.5 })!;
        return [(box.x + at.x) / width, (box.y + at.y) / height] as const;
      })
    );
    return colors.map((color) => {
      const [r, g, b] = color.split(",").map((n) => Number(n) > 128);
      if (r && g) return "黄";
      if (r) return "赤";
      if (g) return "緑";
      return b ? "青" : "なし";
    });
  };
  const lit: [number, number][] = [
    [-1.6, -0.8],
    [1.6, -0.8],
    [-1.6, 0.8],
    [1.6, 0.8],
  ];
  // 光の外。左右と上。
  const outside: [number, number][] = [
    [-2.6, -0.8],
    [2.6, 0.8],
    [-1.6, -1.6],
  ];
  // 箱の右の影。目は遠くにあるので、壁の影の端は見える。
  const shadow: [number, number][] = [[0.67, 0.2]];
  await expect
    .poll(() => onWall([...lit, ...outside, ...shadow]))
    .toEqual(["赤", "緑", "青", "黄", "赤", "黄", "赤", "黄"]);

  await part("simulate").click();
  await expect
    .poll(() => onWall([...lit, ...outside, ...shadow]))
    .toEqual(["赤", "緑", "青", "黄", "なし", "なし", "なし", "なし"]);

  // 出力の左上を覆うマスクは、出力にも模擬投影にも同じ所に出る。
  await openPanel(page, "output");
  await tool(page, "add-mask").click();
  for (const [name, x, y] of [
    ["頂点 1", 0, 0],
    ["頂点 2", 960, 0],
    ["頂点 3", 960, 540],
    ["頂点 4", 0, 540],
  ] as const)
    await movePoint(page, name, x, y);
  await expectColors(output, CORNERS, [BLACK, GREEN, BLUE, YELLOW]);
  await openPanel(page, "mapping");
  await expect.poll(() => onWall(lit)).toEqual(["なし", "緑", "青", "黄"]);

  // 見回しても、当たる所と出力の絵は変わらない。
  const venue = (await part("venue").boundingBox())!;
  await page.mouse.move(venue.x + 60, venue.y + 120);
  await page.mouse.down();
  await page.mouse.move(venue.x + 100, venue.y + 140);
  await page.mouse.up();
  await expect
    .poll(() => onWall([...lit, ...outside]))
    .toEqual(["なし", "緑", "青", "黄", "なし", "なし", "なし"]);
  await expectColors(output, CORNERS, [BLACK, GREEN, BLUE, YELLOW]);
});

const GRAY = 128;
/** 壁の上の点 (中央から右と下へ m) に、2 台がそれぞれ当てる光の量。作品の色を 1 とする。 */
async function expectLight(
  outputs: readonly [Page, Page],
  points: readonly [number, number][],
  wanted: readonly (readonly [number, number])[]
) {
  await expect(async () => {
    for (const [k, output] of outputs.entries()) {
      // 隠れた窓は描かない。
      await output.bringToFront();
      const spots = points.map(([x, y]): Spot => [
        (x - (k ? 1 : -1)) / 4 + 0.5,
        y / 2.25 + 0.5,
      ]);
      (await shownColors(output, spots)).forEach((color, i) => {
        const light = (Number(color.split(",")[0]) / GRAY) ** 2.2;
        expect(
          Math.abs(light - wanted[i]![k]!),
          `${points[i]!.join()} の ${k + 1} 台目 → ${light}`
        ).toBeLessThan(0.03);
      });
    }
  }).toPass({ timeout: 30_000 });
}
/** 絵の端からの近さで入れ替わる。どの点でも合計は 1。 */
const LAPPED: [number, number][] = [
  [-0.8, 0],
  [-0.5, 0],
  [0, 0],
  [0.5, 0],
  [0.8, 0],
];
const BLENDED = [
  [0.9, 0.1],
  [0.75, 0.25],
  [0.5, 0.5],
  [0.25, 0.75],
  [0.1, 0.9],
] as const;

test("平らな面に重ねて並べた 2 台は、1 枚の壁として光を分け合う (#1493)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(
    page,
    "灰色",
    "public",
    paint(`rgb(${GRAY},${GRAY},${GRAY})`)
  );
  // 会場から作る画面が保存する形。1 台が 4 m × 2.25 m で、中央の 2 m が重なる。
  const stage = await createStage(page, "横長の壁", {
    seat: [0, 0, 4],
    solids: [-1, 1].map((x, i) => ({
      code: `PS${i + 1}`,
      name: i ? "右" : "左",
      kind: "display" as const,
      params: { w: 4, h: 2.25 },
      pos: [x, 1.2, 0] as [number, number, number],
      rot: [0, 0, 0] as [number, number, number],
      pixels: [1920, 1080] as [number, number],
    })),
    projectors: [],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const first = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(page.locator('[data-part="output-state"]').first()).toHaveText(
    "映しています"
  );
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "出力 2を開く" }).click();
  const second = await popup;
  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expect(part("loading")).toBeHidden();
  await pickSurface(page, "左");
  await part("place").click();
  await part("fill").click();
  await expectLight([first, second], LAPPED, BLENDED);
});

test("2 台が重なる所は光を分け合い、影と外した面はもう 1 台が受け持つ (#1410)", async ({
  page,
}) => {
  // GPU の無い runner では、描画に追われて操作 1 つに 0.5 秒かかる。
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(
    page,
    "灰色",
    "public",
    paint(`rgb(${GRAY},${GRAY},${GRAY})`)
  );
  const plane = {
    code: "W",
    name: "壁",
    kind: "plane" as const,
    params: { w: 6, h: 2.25 },
    pos: [0, 1.2, 0] as [number, number, number],
  };
  // 1 台が 4 m × 2.25 m を照らす。中央の 2 m が重なる。
  const lens = (x: number, code: string) => ({
    pos: [x, 1.2, 4] as [number, number, number],
    target: [x, 1.2, 0] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 1,
    mount: code === "P1" ? "左" : "右",
    code,
  });
  const stage = await createStage(page, "重なる壁", {
    seat: [0, 0, 4],
    solids: [
      plane,
      {
        code: "B",
        name: "箱",
        kind: "box",
        params: { w: 0.3, h: 0.3, d: 0.3 },
        pos: [0.5, 0.5, 1],
      },
    ],
    projectors: [lens(-1, "P1"), lens(1, "P2")],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const first = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="output"]').click();
  await expect(page.locator('[data-part="output-state"]').first()).toHaveText(
    "映しています"
  );
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "出力 2を開く" }).click();
  const second = await popup;
  const outputs = [first, second] as const;

  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expect(part("loading")).toBeHidden();
  await pickSurface(page, "壁");
  await part("place").click();
  await part("fill").click();
  await onlyVenue(page);
  /** 重なりの分け方は「出力」にある。選んだら、会場の絵へ戻る。 */
  const overlap = async (label: string) => {
    await openPanel(page, "output");
    await part("overlap").selectOption({ label });
    await openPanel(page, "mapping");
  };

  // 箱の影。左の台からは x = 1.0、右の台からは x = 0.33 の下のほうに落ちる。
  const shadows: [number, number][] = [
    [0.33, 0.93],
    [0.95, 0.93],
  ];
  const filled = [
    [1, 0],
    [0, 1],
  ] as const;
  await expectLight(outputs, [...LAPPED, ...shadows], [...BLENDED, ...filled]);

  await page.bringToFront();
  await overlap("境目で分ける");
  await expectLight(
    outputs,
    [[-0.8, 0], [-0.1, 0], [0.1, 0], [0.8, 0], ...shadows],
    [[1, 0], [1, 0], [0, 1], [0, 1], ...filled]
  );

  // 模擬投影では、分け合えば 1 台の所と同じ明るさ、そのまま重ねると明るい。
  await page.bringToFront();
  await part("simulate").click();
  const brightness = async () => {
    const box = (await part("venue-lines").boundingBox())!;
    const { width, height } = page.viewportSize()!;
    const outline = await part("venue-lines")
      .locator('[data-kind="surface"]')
      .getAttribute("points");
    const [topLeft, topRight, bottomRight, bottomLeft] = outline!
      .split(" ")
      .map((pair) => pair.split(",").map(Number))
      .map(([x, y]) => ({ x: x!, y: y! }));
    const place = quadHomography({
      topLeft: topLeft!,
      topRight: topRight!,
      bottomRight: bottomRight!,
      bottomLeft: bottomLeft!,
    })!;
    const colors = await shownColors(
      page,
      [-2, -0.5, 0, 0.5].map((x) => {
        const at = transformPoint(place, { x: x / 6 + 0.5, y: 0.5 })!;
        return [(box.x + at.x) / width, (box.y + at.y) / height] as const;
      })
    );
    const [alone, ...both] = colors.map((color) => Number(color.split(",")[0]));
    return both.map((light) => light - alone!);
  };
  await expect(async () => {
    for (const gap of await brightness()) expect(Math.abs(gap)).toBeLessThan(5);
  }).toPass();
  await overlap("ぼかして入れ替わる");
  await openPanel(page, "output");
  await expect(part("overlap-width")).toHaveValue("100");
  await openPanel(page, "mapping");
  await expect(async () => {
    for (const gap of await brightness()) expect(Math.abs(gap)).toBeLessThan(5);
  }).toPass();
  await overlap("そのまま重ねる");
  await expect(async () => {
    for (const gap of await brightness()) expect(gap).toBeGreaterThan(25);
  }).toPass();
  await expectLight(outputs, [[0, 0]], [[1, 1]]);

  // 壁に映さない機器を外すと、残りが全量で受け持つ。保存して開き直しても同じ。
  await page.bringToFront();
  await overlap("ぼかして入れ替わる");
  await part("lit-by-row").locator("summary").click();
  const lit = part("lit-by").getByRole("button");
  await expect(lit).toHaveText([/左/, /右/]);
  await lit.first().click();
  await expect(lit.first()).toHaveAttribute("aria-pressed", "false");
  await expectLight(
    outputs,
    [
      [-0.9, 0],
      [-0.5, 0],
      [0.5, 0],
    ],
    [
      [0, 1],
      [0, 1],
      [0, 1],
    ]
  );

  await page.bringToFront();
  await editCopy(page);
  await lit.first().click();
  await overlap("そのまま重ねる");
  await openOriginal(page);
  await openPanel(page, "output");
  await expect(part("overlap")).toHaveValue("blend");
  await openPanel(page, "mapping");
  await pickSurface(page, "壁");
  await expect(lit.first()).toHaveAttribute("aria-pressed", "false");
});

test("出力の補正には機器から見た面の形が下絵に出て、出力窓には出ない (#1415)", async ({
  page,
}) => {
  // GPU の無い runner では、描画に追われて操作 1 つに 0.5 秒かかる。
  test.setTimeout(60_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(page, "四色", "public", quarters());
  const lens = {
    target: [0, 1.2, 0] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 1,
  };
  const stage = await createStage(page, "小さい壁", {
    seat: [0, 0, 4],
    // 照らす範囲の 4 m × 2.25 m のうち、中央の 2 m × 1.2 m だけに壁がある。
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 2, h: 1.2 },
        pos: [0, 1.2, 0],
      },
    ],
    projectors: [
      { ...lens, pos: [0, 1.2, 4], mount: "正面", code: "P1" },
      { ...lens, pos: [1, 1.2, 4], mount: "右", code: "P2" },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  await expect(page.locator('[data-surface="loading"]')).toBeHidden();
  await openPanel(page, "output");
  // 出力の一覧で選んだ機器の絵が出る。
  const devices = page.locator('[data-control="select-output"]');
  await expect(devices.first()).toHaveAttribute("aria-pressed", "true");
  await expect(tool(page, "output-row")).toBeHidden();

  /** 補正の絵の、出力の中の位置の明るさ。灰色なら true。 */
  const shaded = async (spots: readonly Spot[]) => {
    const box = (await tool(page, "box").boundingBox())!;
    const { width, height } = page.viewportSize()!;
    const colors = await shownColors(
      page,
      spots.map(([x, y]): Spot => [
        (box.x + box.width * x) / width,
        (box.y + box.height * y) / height,
      ])
    );
    return colors.map((color) => Number(color.split(",")[0]) > 15);
  };
  const spots: Spot[] = [
    [0.45, 0.45],
    [0.7, 0.45],
    [0.9, 0.45],
  ];
  await expect.poll(() => shaded(spots)).toEqual([true, true, false]);
  await expectColors(output, spots, [BLACK, BLACK, BLACK]);

  // 補正で絵の右端を縮めると、下絵も付いて動く。
  await movePoint(page, "右上", 960, 0);
  await movePoint(page, "右下", 960, 1080);
  await expect
    .poll(() => shaded([[0.2, 0.45], ...spots]))
    .toEqual([true, false, false, false]);
});

test("テストパターンと面の枠線は、合わせた形のまま出力に映り、保存には残らない (#1453)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "四色", "public", quarters());
  await relayCastApi(page);
  await openConsole(page);

  // 作品を選ぶ前から、柄を映して合わせられる。
  await openPanel(page, "check");
  const pattern = page.getByLabel("テストパターン");
  await pattern.selectOption({ label: "白" });
  await expect(page.locator('[data-part="testing"]')).toHaveText(
    "テストパターン: 白"
  );
  await openPanel(page, "output");
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: /を開く$/ }).click();
  const output = await popup;
  const WHITE = "255,255,255";
  await expectColors(output, CORNERS, Array<string>(4).fill(WHITE));
  await openPanel(page, "mapping");
  await shrinkToRight(page);
  const white = [BLACK, BLACK, ...Array<string>(4).fill(WHITE)];
  await expectColors(output, RIGHT_HALF, white);

  // 作品を映しても柄が続き、やめると作品になる。
  await openPanel(page, "works");
  await selectWork(page, id);
  await page.locator('[data-control="start"]').click();
  await expect(page.locator('[data-part="state"]')).toHaveText("映しています");
  await expectColors(output, RIGHT_HALF, white);
  await openPanel(page, "check");
  await pattern.selectOption({ label: "なし (作品を映す)" });
  await expectColors(output, RIGHT_HALF, SHRUNK);

  // 枠線と十字は、作品に重なる。右半分に映した面の中央は (0.75, 0.5)。
  await page.getByLabel("面の枠線と十字を映す").check();
  const CENTER: Spot = [0.75, 0.5];
  await expectColors(output, [...RIGHT_HALF, CENTER], [...SHRUNK, WHITE]);
  await expect(page.locator('[data-part="testing"]')).toHaveText(
    "枠線を表示中"
  );
  await page.getByLabel("面の枠線と十字を映す").uncheck();
  await expect(page.locator('[data-part="testing"]')).toBeHidden();
  await page.locator('[data-control="end"]').click();
});

test("面に配った形でも、枠線と十字と柄が、面の置いた所に出る (#1453)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
  const stage = await createStage(page, "壁", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 2, h: 1.125 },
        pos: [0, 1.2, 0],
      },
    ],
    // 壁は、照らす範囲 (4 m × 2.25 m) の中央の半分。
    projectors: [
      {
        pos: [0, 1.2, 4],
        target: [0, 1.2, 0],
        width: 1920,
        height: 1080,
        throwRatio: 1,
        mount: "正面",
        code: "P1",
      },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator("#cast-stage")).toContainText("壁");
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await openPanel(page, "mapping");
  await mapBy(page, "surface");
  await expect(page.locator('[data-surface="loading"]')).toBeHidden();
  await pickSurface(page, "壁");
  await page.locator('[data-surface="place"]').click();
  await page.locator('[data-surface="fill"]').click();
  const spots: Spot[] = [
    [0.1, 0.5],
    [0.3, 0.4],
    [0.5, 0.5],
  ];
  await expectColors(output, spots, [BLACK, RED, RED]);
  await openPanel(page, "check");
  await page.getByLabel("面の枠線と十字を映す").check();
  await expectColors(output, spots, [BLACK, RED, "255,255,255"]);
  await page.getByLabel("テストパターン").selectOption({ label: "色の帯" });
  // 左から 2 番目の帯は黄。
  await expectColors(
    output,
    [
      [0.1, 0.5],
      [0.34, 0.4],
    ],
    [BLACK, YELLOW]
  );
});

test("選んだ面だけを映し、やめると元の表示に戻る (#1457)", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const id = await createWork(page, "赤", "public", paint("rgb(255,0,0)"));
  // 照らす範囲 (4 m × 2.25 m) の左右に、1 枚ずつ。
  const panel = (code: string, name: string, x: number) => ({
    code,
    name,
    kind: "plane" as const,
    params: { w: 1.6, h: 0.9 },
    pos: [x, 1.2, 0] as [number, number, number],
  });
  const stage = await createStage(page, "2 枚の板", {
    seat: [0, 0, 4],
    solids: [panel("L", "左の板", -1), panel("R", "右の板", 1)],
    projectors: [
      {
        pos: [0, 1.2, 4],
        target: [0, 1.2, 0],
        width: 1920,
        height: 1080,
        throwRatio: 1,
        mount: "正面",
        code: "P1",
      },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await expect(page.locator("#cast-stage")).toContainText("2 枚の板");
  await selectWork(page, id);
  const output = await startInNewOutput(page);
  await openPanel(page, "mapping");
  await mapBy(page, "surface");
  await expect(page.locator('[data-surface="loading"]')).toBeHidden();
  for (const name of ["左の板", "右の板"]) {
    await pickSurface(page, name);
    await page.locator('[data-surface="place"]').click();
  }
  const sides: Spot[] = [
    [0.25, 0.5],
    [0.75, 0.5],
  ];
  await expectColors(output, sides, [RED, RED]);
  const testing = page.locator('[data-part="testing"]');
  await page.getByLabel("映す面").selectOption({ label: "選んだ面だけ" });
  await expectColors(output, sides, [BLACK, RED]);
  await expect(testing).toHaveText("右の板だけを表示中");
  await pickSurface(page, "左の板");
  await expectColors(output, sides, [RED, BLACK]);
  await expect(testing).toHaveText("左の板だけを表示中");
  await page.getByLabel("映す面").selectOption({ label: "すべて" });
  await expectColors(output, sides, [RED, RED]);
  await expect(testing).toBeHidden();
});

test("出力ごとの明るさと色は、重なりの分け方と一緒に効き、保存できる (#1454)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(
    page,
    "灰色",
    "public",
    paint("rgb(128,128,128)")
  );
  // 1 台が 4 m 幅を照らす。中央の 2 m が重なる。
  const lens = (x: number, code: string) => ({
    pos: [x, 1.2, 4] as [number, number, number],
    target: [x, 1.2, 0] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 1,
    mount: code === "P1" ? "左" : "右",
    code,
  });
  const stage = await createStage(page, "色の違う 2 台", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 6, h: 2.25 },
        pos: [0, 1.2, 0],
      },
    ],
    projectors: [lens(-1, "P1"), lens(1, "P2")],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expect(part("loading")).toBeHidden();
  await pickSurface(page, "壁");
  await part("place").click();
  await part("fill").click();
  await onlyVenue(page);

  // 左の台だけの所と、2 台で半分ずつ受け持つ所。
  const spots: Spot[] = [
    [0.25, 0.5],
    [0.75, 0.5],
  ];
  const expectPixels = (wanted: readonly (readonly number[])[]) =>
    expect(async () => {
      const seen = await shownColors(output, spots);
      seen.forEach((color, i) =>
        color
          .split(",")
          .forEach((value, k) =>
            expect(
              Math.abs(Number(value) - wanted[i]![k]!),
              `${i} → ${color}`
            ).toBeLessThan(3)
          )
      );
    }).toPass({ timeout: 20_000 });
  const half = 0.5 ** (1 / 2.2);
  const gray = (value: number) => [value, value, value];
  await expectPixels([gray(128), gray(128 * half)]);

  await openPanel(page, "output");
  await page.getByText("明るさと色").click();
  const level = (key: string) => page.locator(`[data-color="${key}"]`);
  await level("brightness").fill("50");
  await level("red").fill("150");
  await expect(page.locator('[data-color-value="red"]')).toHaveText("150%");
  await expect(tool(page, "color-changed")).toBeVisible();
  const tinted = [96, 64, 64];
  await expectPixels([tinted, tinted.map((value) => value * half)]);

  // コントラストを 0 にしても、マスクは黒のまま。
  await tool(page, "add-mask").click();
  await movePoint(page, "頂点 1", 0, 0);
  await movePoint(page, "頂点 4", 0, 1080);
  await movePoint(page, "頂点 2", 960, 0);
  await movePoint(page, "頂点 3", 960, 1080);
  await level("contrast").fill("0");
  await expectPixels([gray(0), gray(127.5 * half)]);
  await tool(page, "undo").click();
  await expect(level("contrast")).toHaveValue("100");
  await tool(page, "remove").click();

  // 模擬投影でも、左の台だけが赤く暗い。
  await openPanel(page, "mapping");
  await part("simulate").click();
  await expect(async () => {
    const box = (await part("venue-lines").boundingBox())!;
    const { width, height } = page.viewportSize()!;
    const outline = (await part("venue-lines")
      .locator('[data-kind="surface"]')
      .getAttribute("points"))!
      .split(" ")
      .map((pair) => pair.split(",").map(Number));
    const [topLeft, topRight, bottomRight, bottomLeft] = outline.map(
      ([x, y]) => ({ x: x!, y: y! })
    ) as [Point, Point, Point, Point];
    const place = quadHomography({
      topLeft,
      topRight,
      bottomRight,
      bottomLeft,
    })!;
    const colors = await shownColors(
      page,
      [-2, 2].map((x): Spot => {
        const at = transformPoint(place, { x: x / 6 + 0.5, y: 0.5 })!;
        return [(box.x + at.x) / width, (box.y + at.y) / height];
      })
    );
    const [left, right] = colors.map((color) => color.split(",").map(Number));
    expect(left![0]! - left![1]!).toBeGreaterThan(15);
    expect(Math.abs(right![0]! - right![1]!)).toBeLessThan(3);
    expect(right![1]! - left![1]!).toBeGreaterThan(30);
  }).toPass({ timeout: 20_000 });

  // 複製のほうを元の色に戻してから、残した形を開き直す。
  await editCopy(page);
  await openPanel(page, "output");
  await tool(page, "reset-color").click();
  await expectPixels([gray(128), gray(128 * half)]);
  await openOriginal(page);
  await expectPixels([tinted, tinted.map((value) => value * half)]);
});

test("面とマスクのふちをぼかすと、光の量がなだらかに変わり、保存できる (#1458)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/edit");
  await login(page);
  const work = await createWork(
    page,
    "灰色",
    "public",
    paint("rgb(200,200,200)")
  );
  // 16:9 の壁が、出力のちょうど全体に映る。
  const stage = await createStage(page, "正面の壁", {
    seat: [0, 0, 4],
    solids: [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 4, h: 2.25 },
        pos: [0, 1.2, 0],
      },
    ],
    projectors: [
      {
        pos: [0, 1.2, 4],
        target: [0, 1.2, 0],
        width: 1920,
        height: 1080,
        throwRatio: 1,
        mount: "正面",
        code: "P1",
      },
    ],
  });
  await relayCastApi(page);
  await openConsole(page, stage);
  await selectWork(page, work);
  const output = await startInNewOutput(page);
  /** 光の量。作品の色を 1 とする。 */
  const expectLight = (spots: readonly Spot[], wanted: readonly number[]) =>
    expect(async () => {
      const seen = (await shownColors(output, spots)).map(
        (color) => (Number(color.split(",")[0]) / 200) ** 2.2
      );
      seen.forEach((light, i) =>
        expect(
          Math.abs(light - wanted[i]!),
          `${spots[i]!.join()} → ${light}`
        ).toBeLessThan(0.03)
      );
    }).toPass({ timeout: 20_000 });
  const half = (value: number) => value * value * (3 - 2 * value);

  await page.locator('[data-panel-toggle="mapping"]').click();
  await mapBy(page, "surface");
  const part = (name: string) => page.locator(`[data-surface="${name}"]`);
  await expect(part("loading")).toBeHidden();
  await pickSurface(page, "壁");
  await part("place").click();
  await expectLight([[0.5, 0.02]], [1]);
  await page.getByText("ふちのぼかし (m)").click();
  const edge = (key: string) =>
    page.locator(`[data-number="fade"][data-key="${key}"]`);
  // 上の端だけを 0.9 m (高さの 4 割) ぼかす。
  await edge("top").fill("0.9");
  await edge("top").press("Enter");
  await expect(part("fade-value")).toHaveText("0.9 · 0 · 0 · 0");
  const column: Spot[] = [
    [0.85, 0.01],
    [0.85, 0.1],
    [0.85, 0.2],
    [0.85, 0.45],
    [0.85, 0.99],
    [0.01, 0.6],
  ];
  const top = [half(0.025), half(0.25), half(0.5), 1, 1, 1];
  await expectLight(column, top);
  // 左もぼかすと、隅では両方が掛かる。
  await edge("left").fill("1.6");
  await edge("left").press("Enter");
  await expectLight([[0.2, 0.2]], [0.25]);
  await tool(page, "undo").click();
  await expectLight(column, top);

  // マスクは、中が黒のまま、外側へぼける。
  await openPanel(page, "output");
  await tool(page, "add-mask").click();
  await setNumber(page, "mask-blur", 192);
  const across: Spot[] = [
    [0.5, 0.5],
    [0.38, 0.6],
    [0.325, 0.6],
    [0.26, 0.6],
  ];
  // 置いたときのマスクは、出力の中央の 1/4。
  await expectLight(across, [0, 0, 0.5, 1]);

  await editCopy(page);
  await setNumber(page, "mask-blur", 0);
  await expectLight(across, [0, 0, 1, 1]);
  await openOriginal(page);
  await expectLight(across, [0, 0, 0.5, 1]);
  await expectLight(column, top);

  // 四隅を手で置く形でも、面のふちをぼかせる。
  await openPanel(page, "mapping");
  await mapBy(page, "hand");
  await tool(page, "items").getByRole("button", { name: "面 1" }).click();
  await setNumber(page, "fade-bottom", 432);
  await expectLight(
    [
      [0.5, 0.1],
      [0.5, 0.8],
      [0.5, 0.99],
    ],
    [1, 0.5, half(0.025)]
  );
});
