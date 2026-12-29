/** 画面の証跡: Cast の上演。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect } from "@playwright/test";
import sharp from "sharp";

import {
  createStage,
  createWork,
  mapBy,
  openConsole,
  pickSurface,
  relayCastApi,
  selectWork,
  startInNewOutput,
} from "../cast-stage";
import {
  closeSaved,
  addCollection,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
} from "../studio-helpers";
import { login } from "../helpers";
import { WEB_ORIGIN } from "../origins";
import { exhibition } from "../stage-example";
import { MOTION_VIEWPORT, captureFor, settle, type ShotArea } from "./capture";
import { test } from "./steady";

const SHOTS = [
  { file: "cast-select.png", caption: "Cast — 映す作品を選ぶ #1213" },
  {
    file: "cast-playing.png",
    caption: "Cast — 上演中。主の窓は作品でいっぱいになる #1213",
  },
  {
    file: "cast-output.png",
    caption: "Cast — 同じ作品を映している出力窓 (文字を重ねない) #1213",
  },
  {
    file: "cast-checks.png",
    caption: "Cast — 「確認」の環境チェック。左端の列に警告の数が出る #1334",
  },
  {
    file: "cast-cue-panel.png",
    caption: "Cast — 幕間の演出を選んで試す。会場には文字を出さない #873",
  },
  {
    file: "cast-cues.png",
    caption:
      "Cast — 出力窓に出る幕間の演出 5 種類 (残像・光の軌跡・幕間・星群・等高線) #873",
  },
  {
    file: "cast-collection-link.png",
    caption: "コレクションから Cast を開く #1437",
  },
  {
    file: "cast-collection.png",
    caption:
      "Cast — コレクションの作品を順に映し、確かめた演目を残す #1437 #1113",
  },
  {
    file: "cast-collection-simulate.png",
    caption: "Cast — 会場の模型に映した様子を見る #1441",
  },
  {
    file: "stage-calls.png",
    caption: "ステージのページ — 持ち主が開いている作品の募集 #1111",
  },
  {
    file: "stage-performances.png",
    caption: "ステージのページ — いま上演中 #1508",
  },
  {
    file: "cast-collection-program.png",
    caption: "コレクションのページ — Cast で映す作品を選ぶダイアログ #1112",
  },
  {
    file: "collection-show.png",
    caption: "コレクションのページ — 上演の案内と、実際に映した作品 #1451",
  },
  {
    file: "collection-show-dialog.png",
    caption: "コレクションのページ — 上演の案内を書くダイアログ #1451",
  },
  {
    file: "cast-collection-narrow.png",
    caption: "Cast — 順に映す操作 (狭い幅) #1437",
  },
  {
    file: "cast-refused.png",
    caption: "Cast — 差し替えを断られ、理由を帯に出して今の映像を続ける #1213",
  },
  {
    file: "cast-narrow.png",
    caption: "Cast — エディタと並べた幅。操作と状態の帯は残る #1213",
  },
  {
    file: "cast-blackout.webp",
    caption: "Cast — 暗転、暗転したままの差し替え、復帰、終了 #1213",
  },
  {
    file: "cast-mapping.png",
    caption:
      "Cast — マッピング。面 2 つの四隅とマスクを合わせ、ステージごとに保存する画面 #1225 #1349",
  },
  {
    file: "cast-mapped-output.png",
    caption: "Cast — 合わせた形で映している出力窓。面の外とマスクは黒 #1225",
  },
  {
    file: "cast-mapping-drag.webp",
    caption: "Cast — 四隅とマスクの頂点を引いて合わせる #1225",
  },
  {
    file: "cast-surfaces.png",
    caption:
      "Cast — 面を上の一覧で選び、下で調整する。作品・面・会場を並べて見る #1398 #1448",
  },
  {
    file: "cast-spread.png",
    caption: "Cast — 視点を決めて、見えている面へまとめて配る #1400",
  },
  {
    file: "cast-spread-done.png",
    caption: "Cast — まとめて配った後。別の位置から見た会場 #1400",
  },
  {
    file: "cast-panes.png",
    caption: "Cast — 会場のパネルを最小化し、作品のパネルを広げた画面 #1402",
  },
  {
    file: "cast-simulate.png",
    caption:
      "Cast — 模擬投影。届かない所と影には映らず、重なる所は分け合う #1404 #1410",
  },
  {
    file: "cast-surface-output.png",
    caption: "Cast — 「出力」。出力を選び、四隅の補正とマスクを直す #1448",
  },
  {
    file: "cast-surfaces-narrow.png",
    caption: "Cast — 投影面に配る編集の、エディタと並べた幅 #1398",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

/** 同じ大きさの絵を、間を空けて縦に並べる。 */
async function stack(images: readonly Buffer[], path: string): Promise<void> {
  const { width = 0, height = 0 } = await sharp(images[0]).metadata();
  const step = height + 16;
  await sharp({
    create: {
      width,
      height: step * images.length - 16,
      channels: 3,
      background: "white",
    },
  })
    .composite(
      images.map((input, index) => ({ input, left: 0, top: index * step }))
    )
    .png()
    .toFile(path);
}

/** 動いていることが分かる作品。`hue` で 2 つを見分ける。 */
const orbit = (hue: number): string => `
const canvas = document.createElement("canvas");
canvas.width = innerWidth;
canvas.height = innerHeight;
canvas.style.display = "block";
document.body.append(canvas);
const context = canvas.getContext("2d");
const draw = (time) => {
  context.fillStyle = "hsl(${hue} 60% 12%)";
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (let index = 0; index < 24; index += 1) {
    const angle = time / 1600 + (index * Math.PI) / 12;
    context.fillStyle = "hsl(${hue} 80% " + (35 + index * 2) + "%)";
    context.beginPath();
    context.arc(
      canvas.width / 2 + Math.cos(angle) * 380,
      canvas.height / 2 + Math.sin(angle * 2) * 260,
      28 + index * 2, 0, Math.PI * 2
    );
    context.fill();
  }
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);
`;

function scenes(): void {
  test("Cast の上演 @shots", async ({ browser }, info) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: info.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      const first = await createWork(page, "tidal-orbit", "public", orbit(190));
      const second = await createWork(page, "ember-orbit", "public", orbit(20));
      let closed = false;
      await relayCastApi(page, () =>
        Promise.resolve<Record<string, string>>(
          closed
            ? {
                "X-Test-Environment": "production",
                "X-Test-Cast": "beta",
                "X-Test-Others": "production",
              }
            : {}
        )
      );
      await openConsole(page);
      const selected = page.locator('[data-part="selected-title"]');
      const state = page.locator('[data-part="state"]');
      await selectWork(page, first);
      await expect(selected).toHaveText("tidal-orbit");
      await settle(page);
      await page.screenshot({ path: shotPath("cast-select.png") });

      const output = await startInNewOutput(page);
      await expect(state).toHaveText("映しています");
      await page.keyboard.press("Escape");
      await settle(page);
      await page.screenshot({ path: shotPath("cast-playing.png") });
      await output.screenshot({ path: shotPath("cast-output.png") });

      await page.locator('[data-panel-toggle="check"]').click();
      await expect(page.locator('[data-part="output-checks"]')).toContainText(
        "fps"
      );
      await page.screenshot({ path: shotPath("cast-checks.png") });

      closed = true;
      await page.locator('[data-panel-toggle="works"]').click();
      await page.locator('[data-control="start"]').click();
      await expect(page.locator('[data-part="refusal"]')).toBeVisible();
      await page.screenshot({ path: shotPath("cast-refused.png") });
      closed = false;

      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 640, height: 800 });
      await settle(page);
      await page.screenshot({ path: shotPath("cast-narrow.png") });
      await page.setViewportSize(MOTION_VIEWPORT);
      await settle(page);

      const from = (Date.now() - started) / 1000;
      const blackout = page.locator('[data-control="blackout"]');
      await page.waitForTimeout(800);
      await blackout.click();
      await page.waitForTimeout(600);
      await page.locator('[data-panel-toggle="works"]').click();
      await selectWork(page, second);
      await expect(selected).toHaveText("ember-orbit");
      await page.locator('[data-control="start"]').click();
      await expect(state).toHaveText("映しています");
      await page.waitForTimeout(600);
      await page.keyboard.press("Escape");
      await blackout.click();
      await page.waitForTimeout(1200);
      await page.locator('[data-control="end"]').click();
      await page.waitForTimeout(800);
      await saveMotion(page, info, {
        file: "cast-blackout.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("Cast のマッピング @shots", async ({ browser }, info) => {
    // 操作と録画に 12 秒、束ねるのに 8 秒ほど。遅い runner の分を見込む (#1245)。
    test.setTimeout(60_000);
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: info.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      const work = await createWork(page, "tidal-orbit", "public", orbit(190));
      const stage = await createStage(page, "展示室", exhibition);
      await relayCastApi(page);
      await openConsole(page, stage);
      await selectWork(page, work);
      const output = await startInNewOutput(page);
      await page.locator('[data-panel-toggle="mapping"]').click();
      const tool = (name: string) => page.locator(`[data-map="${name}"]`);
      const box = (await tool("box").boundingBox())!;
      const drag = async (name: string, x: number, y: number, steps = 1) => {
        await page.getByRole("button", { name, exact: true }).hover();
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * x, box.y + box.height * y, {
          steps,
        });
        await page.mouse.up();
      };
      // 作品が動き続けるので全コマが違う画になり、録った長さがそのまま束ねる時間と
      // 大きさになる (#1245)。形はあらかた合わせておき、録るのは四隅の 1 つとマスクの
      // 頂点 1 つを引くところだけにする。
      await drag("右上", 0.46, 0.2);
      await drag("右下", 0.46, 0.8);
      await tool("add-face").click();
      await drag("左上", 0.54, 0.2);
      await settle(page);

      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(300);
      await drag("左下", 0.54, 0.8, 15);
      await page.waitForTimeout(300);
      await tool("add-mask").click();
      await drag("頂点 1", 0.36, 0.44);
      await drag("頂点 2", 0.66, 0.34, 15);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-mapping.png") });
      await output.screenshot({ path: shotPath("cast-mapped-output.png") });
      await saveMotion(page, info, {
        file: "cast-mapping-drag.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  // 上の試験に足さない。`saveMotion` は録画を書き終えるためにページを閉じる。
  test("Cast の幕間の演出 @shots", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(MOTION_VIEWPORT);
    await page.goto("/edit");
    await login(page);
    const id = await createWork(page, "tidal-orbit", "public", orbit(190));
    await relayCastApi(page);
    await openConsole(page);
    await selectWork(page, id);
    const output = await startInNewOutput(page);
    await page.locator("summary", { hasText: "幕間の演出" }).click();

    const cues: Buffer[] = [];
    await page
      .getByRole("combobox", { name: "幕間の演出" })
      .selectOption("echo");
    await page.locator('[data-control="try-cue"]').click();
    for (const cue of ["echo", "orbit", "iris", "stars", "contours"]) {
      await page
        .getByRole("combobox", { name: "幕間の演出" })
        .selectOption(cue);
      await expect(
        output.locator(`[data-cue="${cue}"]:only-of-type`)
      ).toHaveCSS("opacity", "1");
      cues.push(await output.screenshot());
      if (cue === "iris") {
        await page.screenshot({ path: shotPath("cast-cue-panel.png") });
      }
    }
    await page.locator('[data-control="try-cue"]').click();
    await stack(cues, shotPath("cast-cues.png"));
  });

  test("Cast で順に映すコレクション @shots", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(MOTION_VIEWPORT);
    await createStudioAsHost(page, { title: "空間表現の授業" });
    const stage = await createStage(page, "展示室", exhibition);
    await callApi(page, "PUT", `/api/stages/${stage}`, {
      name: "展示室",
      visibility: "public",
      scene: exhibition,
      revision: 1,
    });
    await addCollection(page, {
      title: "第 3 回 波",
      playSeconds: 40,
      stage: `${WEB_ORIGIN}/stages/${stage}`,
    });
    const path = new URL(page.url()).pathname.replace(/^\/ja/, "");
    for (const [title, hue] of [
      ["tidal-orbit", 190],
      ["small-harbor", 40],
      ["night-swell", 260],
    ] as const) {
      const sketch = await createWork(page, title, "public", orbit(hue));
      await callApi(page, "POST", `/api${path}/entries`, { sketch });
    }
    await page.reload();
    await settle(page);
    await page.screenshot({ path: shotPath("cast-collection-link.png") });
    await collectionMenu(collection(page, "第 3 回 波"), "作品の並びと長さ");
    const order = page.locator("dialog[data-entry-order]");
    // 1 度は残してから戻す。残る前に戻すと、変わった所が無く、閉じてもページを読み直さない。
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() !== "GET" &&
        response.url().includes("/collections/")
    );
    await order.getByLabel("Cast で映す作品を選ぶ").check();
    await order.getByLabel("「small-harbor」を映す").uncheck();
    await saved;
    await settle(page);
    await order.screenshot({ path: shotPath("cast-collection-program.png") });
    // 選んだものは自動で残る。後の画面に響かないよう、元に戻して閉じる。
    await order.getByLabel("Cast で映す作品を選ぶ").uncheck();
    await closeSaved(order);
    await collectionMenu(collection(page, "第 3 回 波"), "上演の案内");
    const show = page.locator("dialog[data-show-dialog]");
    await show.getByLabel(/^会場/).fill("旧校舎 1 階 展示室");
    await show.getByLabel("始まり").fill("2026-02-01T18:00");
    await show.getByLabel(/^終わり/).fill("2026-02-03T21:00");
    await show.getByLabel("上演した").check();
    await show.getByLabel(/small-harbor/).uncheck();
    await settle(page);
    await show.screenshot({ path: shotPath("collection-show-dialog.png") });
    await show.getByRole("button", { name: "載せる" }).click();
    await expect(page.locator("[data-show='held']")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("collection-show.png") });
    const back = page.url();
    await callApi(page, "PATCH", `/api${path.split("/collections")[0]}`, {
      visibility: "public",
      joinPolicy: "open",
    });
    await page.goto(`/stages/${stage}`);
    await expect(page.locator("[data-stage-calls]")).toContainText("第 3 回");
    await settle(page);
    await page.screenshot({
      path: shotPath("stage-calls.png"),
      fullPage: true,
    });
    await page.goto(back);
    await relayCastApi(page);
    await page.getByRole("link", { name: "Cast で開く" }).click();
    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name: "順に映す" }).click();
    await popup;
    await expect(page.locator('[data-part="state"]')).toHaveText(
      "映しています"
    );
    await page.waitForTimeout(1500);
    await page.locator('[data-part="programs"] button').first().click();
    await page.locator('[data-control="work-fit"]').selectOption("cover");
    await expect(
      page.locator('[data-part="programs"] li').first()
    ).toContainText("未確認");
    await page.getByRole("button", { name: "確認済みにする" }).click();
    await expect(page.locator('[data-part="checked-count"]')).toContainText(
      "1 作が確認済み"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("cast-collection.png") });
    await page.locator('[data-panel-toggle="check"]').click();
    await page.getByLabel("模擬投影").check();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: shotPath("cast-collection-simulate.png") });
    await page.getByLabel("模擬投影").uncheck();
    await page.setViewportSize({ width: 640, height: 800 });
    await page.locator('[data-control="close-surface"]').click();
    await settle(page);
    await page.screenshot({ path: shotPath("cast-collection-narrow.png") });
    await page.locator('[data-panel-toggle="works"]').click();
    await page.getByLabel("ステージのページに「いま上演中」と出す").check();
    const viewer = await page.context().newPage();
    await viewer.setViewportSize(MOTION_VIEWPORT);
    await expect(async () => {
      await viewer.goto(`/stages/${stage}`);
      await expect(viewer.locator("[data-performances] li")).toHaveCount(1, {
        timeout: 500,
      });
    }).toPass();
    await settle(viewer);
    await viewer.screenshot({
      path: shotPath("stage-performances.png"),
      fullPage: true,
    });
  });

  test("Cast の面ごとの配置 @shots", async ({ browser }) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
    });
    try {
      const page = await context.newPage();
      await page.goto("/edit");
      await login(page);
      const work = await createWork(page, "tidal-orbit", "public", orbit(190));
      // 模擬投影は全台の絵を毎フレーム描く。GPU の無い runner では、実機の解像度だと 1 枚撮るのに
      // 15 秒を越えるので、同じ形のまま画素を減らす (#1462)。
      const stage = await createStage(page, "展示室", {
        ...exhibition,
        projectors: exhibition.projectors.map((projector) => ({
          ...projector,
          width: 640,
          height: (projector.height * 640) / projector.width,
        })),
      });
      await relayCastApi(page);
      await openConsole(page, stage);
      await selectWork(page, work);
      await startInNewOutput(page);
      await page.locator('[data-panel-toggle="mapping"]').click();
      await mapBy(page, "surface");
      const part = (name: string) => page.locator(`[data-surface="${name}"]`);
      await expect(part("loading")).toBeHidden();
      for (const name of ["奥の壁", "左の壁"]) {
        await pickSurface(page, name);
        await part("place").click();
      }
      await part("ratio").click();
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-surfaces.png") });
      const venue = page.locator('[data-pane="venue"] .pane-head');
      await venue.click();
      const gap = page.locator("[data-gap]").first();
      for (let i = 0; i < 3; i += 1) await gap.press("ArrowRight");
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-panes.png") });
      await gap.dblclick();
      await venue.click();
      await part("spread").click();
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-spread.png") });
      await part("spread-apply").click();
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-spread-done.png") });
      await page.locator('[data-panel-toggle="output"]').click();
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-surface-output.png") });
      await page.locator('[data-panel-toggle="mapping"]').click();
      await part("simulate").click();
      for (let i = 0; i < 6; i += 1) await gap.press("ArrowLeft");
      const second = page.locator("[data-gap]").nth(1);
      for (let i = 0; i < 8; i += 1) await second.press("ArrowLeft");
      await settle(page);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: shotPath("cast-simulate.png") });
      await page.setViewportSize({ width: 640, height: 800 });
      await settle(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: shotPath("cast-surfaces-narrow.png") });
    } finally {
      await context.close();
    }
  });
}

export const cast: ShotArea = { shots: SHOTS, scenes };
