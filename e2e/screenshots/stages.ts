import { expect } from "@playwright/test";
import { login } from "../helpers";
import { WEB_ORIGIN } from "../origins";
import { exhibition } from "../stage-example";
import {
  boards,
  box,
  deskHit,
  ground,
  groundHit,
  hit,
  match,
  parcel,
  wall,
} from "../venue-light";
import { project, type Optics } from "../../apps/web/src/lib/stages/calibrate";
import type { Vec3 } from "../../apps/web/src/lib/stages/model";
import { captureFor, settle, type ShotArea } from "./capture";
import { test } from "./steady";

const SHOTS = [
  {
    file: "stage-export.png",
    caption: "制作の対象を外れた作者の模型と退避リンク #1137",
  },
  {
    file: "stage-rejected.png",
    caption: "保存を断った後も入力を残し、ダウンロードできる #1137",
  },
  {
    file: "stage-shelf.png",
    caption: "トップの公開ステージ4件と一覧への入口 #1106",
  },
  {
    file: "stage-nav.png",
    caption: "390px でのナビと一覧の「自由に作る」 #1106",
  },
  {
    file: "stage-entry.webp",
    caption: "共通ナビから一覧を開き、ステージの作成に進む #1106",
  },
  { file: "stage-list.png", caption: "公開ステージ一覧 A #1101" },
  {
    file: "stage-detail.png",
    caption:
      "ステージの詳細。回せる模型と、映る所に出る出力ごとの色と番号 #1629",
  },
  {
    file: "stage-detail-mobile.png",
    caption: "390px のステージ詳細。指で回せる高さにする #1629",
  },
  {
    file: "stage-view.webp",
    caption:
      "引いて回し、客席、上から、全体に切り替え、サンプルの映像を動かす #1629 #1633",
  },
  {
    file: "stage-editor.png",
    caption: "ステージエディタの展示室と3台の光 #1095",
  },
  {
    file: "stage-editor-panels.png",
    caption: "シーンの追加メニューとプロジェクタの調整・出力プレビュー #1126",
  },
  {
    file: "stage-editor-narrow.png",
    caption: "390px でのステージ編集の画面サイズ案内 #1152",
  },
  {
    file: "stage-editor-motion.webp",
    caption: "プロジェクタを動かして回転に切り替え、配置を戻す #1128",
  },
  {
    file: "stage-editor-room.png",
    caption:
      "幅5.4 m・奥行き4.2 m・高さ2.7 m の教室。面の付け外しと、はみ出した物の案内。壁の外のプロジェクタの光は中へ届かない #1124 #1201",
  },
  {
    file: "stage-editor-room-motion.webp",
    caption: "部屋の幅・奥行きを変え、奥の壁を外して付け直す #1124",
  },
  {
    file: "stage-detail-room.png",
    caption:
      "6面の部屋の詳細。手前の壁と天井は輪郭だけにして、中を見せる #1124 #1629",
  },
  {
    file: "stage-editor-measure.png",
    caption:
      "床の2点から測った距離で出る2つの候補。寸法線を見比べて実物の側を選ぶ #1130",
  },
  {
    file: "stage-editor-point.png",
    caption: "基準点の名前と位置。別の基準点からの値で入力できる #1130",
  },
  {
    file: "stage-editor-measure-motion.webp",
    caption: "距離を入れて候補を選び、箱の角を測った位置に置く #1130",
  },
  {
    file: "stage-editor-align.png",
    caption:
      "箱の奥の2角を測った位置に合わせる。置く前に、動かした後の輪郭と点ごとのずれを見る #1132",
  },
  {
    file: "stage-editor-align-tilt.png",
    caption: "傾けて置いた板を、3点の採寸点から合わせた結果 #1132",
  },
  {
    file: "stage-editor-align-motion.webp",
    caption:
      "採寸点の座標を入れると輪郭が動き、「配置を適用」で箱がそこへ移る #1132",
  },
  {
    file: "stage-editor-build.png",
    caption:
      "測った4点から続きの壁を作る。作る前に、輪郭・辺の長さ・映す側を見る #1364",
  },
  {
    file: "stage-editor-platform.png",
    caption: "6点の輪郭から作った L 字の台。上面は1つの投影面になる #1142",
  },
  {
    file: "stage-venue-list.png",
    caption: "一覧に並べた「自由に作る」と「実際の会場から作る」 #1144",
  },
  {
    file: "stage-venue-outputs.png",
    caption: "会場で使う出力の数と種類を、最初に聞く #1449",
  },
  {
    file: "stage-venue-target.png",
    caption: "プロジェクタごとに、何に映すかを聞く #1477",
  },
  {
    file: "stage-venue-flat.png",
    caption:
      "平らな面に映すプロジェクタは、映った絵の大きさと高さを入れる #1477",
  },
  {
    file: "stage-venue-lap.png",
    caption: "横長の壁に、2 台を重ねて並べる #1493",
  },
  {
    file: "stage-venue-place.png",
    caption:
      "ディスプレイの大きさ・床からの高さ・間隔を入れると、空間ができて自動で保存される #1449",
  },
  {
    file: "stage-venue-connect.png",
    caption: "プロジェクタごとに窓を開いて、会場に番号を映す #1449",
  },
  {
    file: "stage-venue-corner.png",
    caption: "直角の 2 面の角に、図で光る番号の順に合わせる #1480",
  },
  {
    file: "stage-venue-desk.png",
    caption: "前に置いた箱は、測らなくても大きさが決まる #1480",
  },
  {
    file: "stage-venue-doubt.png",
    caption: "取り違えた角を示す。元に戻すこともできる #1480",
  },
  {
    file: "stage-venue-floor.png",
    caption: "壁と床。角の無い所は、テープの目印に合わせる #1492",
  },
  {
    file: "stage-venue-align.png",
    caption: "物を選び、番号を角に重ねて大きさを入れると、位置が決まる #1449",
  },
  {
    file: "stage-venue-check.png",
    caption: "作った形の輪郭を会場に映して、重なりを確かめる #1449",
  },
  {
    file: "stage-editor-venue.png",
    caption:
      "実際の会場から作る手順の案内。基準点から壁を作り、仮のプロジェクタをこれから合わせる #1144",
  },
  {
    file: "stage-editor-calibrate.png",
    caption:
      "7点の十字からプロジェクタの設定を求める。点ごとのずれと、採用の前の結果を見る #1122",
  },
  {
    file: "stage-calibrate-output.png",
    caption: "テスト図形の窓。求めた設定で模型の輪郭を映して確かめる #1122",
  },
  {
    file: "stage-editor-display.png",
    caption:
      "横置きと縦置きのディスプレイを、壁への投影と一緒に置く。背後に影ができる #1149",
  },
  {
    file: "stage-detail-display.png",
    caption: "ステージの詳細。ディスプレイも出力に数える #1149",
  },
] as const;
const { shotPath, saveMotion } = captureFor<typeof SHOTS>();
function scenes() {
  test("ステージ制作の対象外になった作者の退避 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/edit");
    await login(page);
    const response = await page.request.post("/api/stages", {
      headers: { Origin: WEB_ORIGIN },
      data: {
        name: "展示室 · 白い箱",
        visibility: "unlisted",
        scene: exhibition,
      },
    });
    expect(response.status()).toBe(201);
    const path = "/stages/" + (await response.json()).id;
    await page.goto(path + "/edit");
    const app = page.locator("[data-stage-editor]");
    await expect(app).toHaveAttribute("data-ready", "true");
    await page.context().setExtraHTTPHeaders({
      "X-Test-Environment": "production",
      "X-Test-Editing": "beta",
      "X-Test-Others": "production",
    });
    await app.locator('[data-control="name"]').fill("展示室 · 配置を調整中");
    await expect(app.locator('[data-control="export"]')).toBeVisible();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-rejected.png") });
    const detail = await page.context().newPage();
    await detail.emulateMedia({ reducedMotion: "reduce" });
    await detail.goto(path);
    await expect(detail.getByText("模型の設定（JSON）")).toBeVisible();
    await expect(detail.locator("[data-stage-diagram]")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await settle(detail);
    await detail.screenshot({ path: shotPath("stage-export.png") });
  });
  test("ステージ一覧と詳細 @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 1180, height: 780 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      // 開いたときの回る動きが終わる前の絵を撮らない。
      reducedMotion: "reduce",
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      let id = "";
      const samples = [
        { name: "柱と壁", codes: ["D"], outputs: 1 },
        { name: "箱を重ねる", codes: ["A", "B"], outputs: 2 },
        { name: "斜面と多面体", codes: ["E", "F"], outputs: 2 },
        { name: "展示室 · 白い箱", codes: [], outputs: 3 },
      ];
      for (const { name, codes, outputs } of samples) {
        const scene = {
          ...exhibition,
          solids: exhibition.solids.filter(
            (s) => s.room || !codes.length || codes.includes(s.code)
          ),
          projectors: exhibition.projectors.slice(0, outputs),
        };
        const response = await page.request.post("/api/stages", {
          headers: { Origin: WEB_ORIGIN },
          data: { name, visibility: "public", scene },
        });
        expect(response.status()).toBe(201);
        id = (await response.json()).id;
      }
      await page.goto("/");
      const shelf = page.getByRole("region", { name: "ステージ", exact: true });
      await shelf.scrollIntoViewIfNeeded();
      await expect(shelf.locator('canvas[data-ready="true"]')).toHaveCount(4);
      await settle(page);
      await shelf.screenshot({ path: shotPath("stage-shelf.png") });
      await shelf.getByRole("link", { name: "すべてのステージを見る" }).click();
      const room = page.locator("#stage-" + id);
      await expect(room.locator("canvas")).toHaveAttribute(
        "data-ready",
        "true"
      );
      await settle(page);
      await page.screenshot({ path: shotPath("stage-list.png") });
      await room.click();
      await expect(page.locator("[data-stage-diagram]")).toHaveAttribute(
        "data-ready",
        "true"
      );
      await settle(page);
      await page.screenshot({ path: shotPath("stage-detail.png") });
      const clip = await page.locator(".model").boundingBox();
      if (!clip) throw new Error("模型を撮影できません");
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(400);
      const [x, y] = [clip.x + clip.width / 2, clip.y + clip.height / 3];
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (const by of [180, -220, 0])
        await page.mouse.move(x + by, y + Math.abs(by) / 5, { steps: 24 });
      await page.mouse.up();
      for (const name of ["客席から", "上から", "全体"]) {
        await page.getByRole("button", { name, exact: true }).click();
        await page.waitForTimeout(550);
      }
      for (const name of ["rings", "sweep"]) {
        await page.getByLabel("サンプルの映像").selectOption(name);
        await page.waitForTimeout(1200);
      }
      await saveMotion(page, info, { file: "stage-view.webp", from, clip });
      const narrow = await context.newPage();
      await narrow.setViewportSize({ width: 390, height: 844 });
      await narrow.goto("/stages");
      await expect(
        narrow.locator("[data-stage-diagram]").first()
      ).toHaveAttribute("data-ready", "true");
      await settle(narrow);
      await narrow.screenshot({ path: shotPath("stage-nav.png") });
      await narrow.goto("/stages/" + id);
      await expect(narrow.locator("[data-stage-diagram]")).toHaveAttribute(
        "data-ready",
        "true"
      );
      await settle(narrow);
      await narrow.screenshot({
        path: shotPath("stage-detail-mobile.png"),
        fullPage: true,
      });
      const entry = await context.newPage();
      const start = Date.now();
      await entry.goto("/explore");
      await settle(entry);
      const before = (Date.now() - start) / 1000;
      await entry.waitForTimeout(350);
      await entry
        .locator("header.site-header")
        .getByRole("link", { name: "ステージ", exact: true })
        .click();
      await expect(
        entry.locator("[data-stage-diagram]").first()
      ).toHaveAttribute("data-ready", "true");
      await entry.waitForTimeout(550);
      await entry.getByRole("link", { name: "自由に作る" }).click();
      await expect(entry.locator('[data-part="app"]')).toHaveAttribute(
        "data-ready",
        "true"
      );
      await entry.waitForTimeout(450);
      await saveMotion(entry, info, {
        file: "stage-entry.webp",
        from: before,
        clip: { x: 0, y: 0, width: size.width, height: 400 },
      });
    } finally {
      await context.close();
    }
  });

  test("3D ステージの編集 @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 1280, height: 900 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      const response = await page.request.post("/api/stages", {
        headers: { Origin: WEB_ORIGIN },
        data: {
          name: "展示室 · 白い箱",
          visibility: "unlisted",
          scene: exhibition,
        },
      });
      await page.goto("/stages/" + (await response.json()).id + "/edit");
      const app = page.locator('[data-part="app"]');
      await expect(app).toHaveAttribute("data-ready", "true");
      await app.locator('button[data-code="奥"]').click();
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor.png") });
      await app.locator('button[data-code="PJ1"]').click();
      const add = app.getByRole("button", { name: "追加", exact: true });
      await add.click();
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor-panels.png") });
      await add.click();
      // 3D の動きは模型だけを切り出す。操作欄の文字は広い幅の静止画で見せる。
      await page.setViewportSize({ width: 970, height: 720 });
      await app.locator('[data-part="modes"]').selectOption("1");
      await settle(page);
      const clip = await app.locator('[data-part="viewport"]').boundingBox();
      if (!clip) throw new Error("模型を撮影できません");
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(240);
      const x = app.locator('input[data-k="px"]');
      await x.fill("0.5");
      await x.press("Tab");
      await page.waitForTimeout(360);
      await app.locator('[data-gizmo="rotate"]').click();
      await page.waitForTimeout(360);
      await app.locator('[data-part="reset-placement"]').click();
      await page.waitForTimeout(360);
      await saveMotion(page, info, {
        file: "stage-editor-motion.webp",
        from,
        clip,
      });
      const narrow = await context.newPage();
      await narrow.setViewportSize({ width: 390, height: 844 });
      await narrow.goto("/stages/new");
      const small = narrow.locator('[data-part="app"]');
      await expect(small.locator('[data-part="size-guide"]')).toBeVisible();
      await settle(narrow);
      await small.screenshot({ path: shotPath("stage-editor-narrow.png") });
    } finally {
      await context.close();
    }
  });

  test("部屋の寸法と面の編集 @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 1280, height: 900 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      // 開いたときの回る動きが終わる前の絵を撮らない。
      reducedMotion: "reduce",
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      await page.goto("/stages/new");
      const app = page.locator('[data-part="app"]');
      await expect(app).toHaveAttribute("data-ready", "true");
      await app.locator("button[data-room]").click();
      await app.locator('[data-part="frame-selection"]').click();
      await settle(page);
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(500);
      const set = async (key: string, value: string) => {
        const input = app.locator(`input[data-k="${key}"]`);
        await input.fill(value);
        await input.press("Tab");
        await page.waitForTimeout(700);
      };
      await set("w", "5.4");
      await set("d", "4.2");
      const back = app.locator('[data-room-side="back"]');
      await back.uncheck();
      await page.waitForTimeout(700);
      await back.check();
      await page.waitForTimeout(700);
      await saveMotion(page, info, {
        file: "stage-editor-room-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
      const next = await context.newPage();
      await next.goto("/stages/new");
      const editor = next.locator('[data-part="app"]');
      await expect(editor).toHaveAttribute("data-ready", "true");
      await editor.locator("button[data-room]").click();
      for (const [key, value] of [
        ["w", "5.4"],
        ["d", "4.2"],
        ["h", "2.7"],
      ] as const) {
        const input = editor.locator(`input[data-k="${key}"]`);
        await input.fill(value);
        await input.press("Tab");
      }
      for (const side of ["front", "right", "ceiling"])
        await editor.locator(`[data-room-side="${side}"]`).check();
      await expect(editor.locator('[data-part="room-notes"]')).toContainText(
        "PJ 1"
      );
      await editor.locator('[data-part="frame-selection"]').click();
      await settle(next);
      await editor.screenshot({ path: shotPath("stage-editor-room.png") });
      await expect(next).toHaveURL(/\/stages\/[^/]+\/edit$/);
      await expect(editor.locator('[data-part="save-state"]')).toHaveAttribute(
        "data-save-state",
        "saved"
      );
      await next.goto(next.url().replace(/\/edit$/, ""));
      await expect(next.locator("[data-stage-diagram]")).toHaveAttribute(
        "data-ready",
        "true"
      );
      await settle(next);
      await next
        .locator(".model")
        .screenshot({ path: shotPath("stage-detail-room.png") });
    } finally {
      await context.close();
    }
  });

  test("基準点からの距離で物を置く @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 1280, height: 900 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      const response = await page.request.post("/api/stages", {
        headers: { Origin: WEB_ORIGIN },
        data: {
          name: "体育館の一角",
          visibility: "unlisted",
          scene: {
            ...exhibition,
            solids: [
              ...exhibition.solids.filter((s) => s.room),
              {
                code: "A",
                name: "展示台",
                kind: "box",
                params: { w: 1, h: 0.9, d: 0.6 },
                pos: [2.6, 0.45, 1.6],
              },
            ],
            points: [
              { code: "点1", name: "床のテープ", pos: [-2.5, 0, 0] },
              { code: "点2", name: "柱の角", pos: [2.5, 0, 0] },
              { code: "点3", name: "扉の角", pos: [-3.5, 0, 2.5] },
              { code: "点4", name: "壁の印", pos: [0, 2.2, -3] },
            ],
          },
        },
      });
      expect(response.status()).toBe(201);
      await page.goto("/stages/" + (await response.json()).id + "/edit");
      const app = page.locator('[data-part="app"]');
      await expect(app).toHaveAttribute("data-ready", "true");
      const panel = app.locator('[data-part="measure"]');
      const type = async (field: string, value: string) => {
        await panel.locator(field).fill(value);
        await page.waitForTimeout(500);
      };
      await app.locator('button[data-point="点2"]').click();
      await app
        .locator('[data-k="base"]')
        .selectOption({ label: "点1 床のテープ" });
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor-point.png") });
      await app.locator('button[data-code="A"]').click();
      // 基準線の両側に出る候補を、1 枚に収める。
      await app.locator('[data-part="views"]').selectOption("top");
      await panel.getByText("距離から位置を求める").click();
      await settle(page);
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(400);
      await type('[data-anchor="点1"]', "3");
      await type('[data-anchor="点2"]', "4");
      await type('[data-k="level"]', "0");
      await expect(panel.locator('input[type="radio"]')).toHaveCount(2);
      await panel.locator("[data-measure-apply]").scrollIntoViewIfNeeded();
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor-measure.png") });
      await page.waitForTimeout(500);
      await panel.getByRole("radio", { name: /左へ/ }).check();
      await page.waitForTimeout(700);
      await panel.locator("[data-measure-apply]").click();
      await page.waitForTimeout(900);
      await saveMotion(page, info, {
        file: "stage-editor-measure-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
    } finally {
      await context.close();
    }
  });

  test("測った角から壁を作る @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1100 });
    await page.goto("/edit");
    await login(page);
    await page.goto("/stages/new");
    const app = page.locator('[data-part="app"]');
    await expect(app).toHaveAttribute("data-ready", "true");
    await app.getByRole("button", { name: "追加", exact: true }).click();
    await app.locator('[data-add="build"]').click();
    const panel = app.locator('[data-part="build"]');
    await panel.locator('[data-length="height"]').fill("1.4");
    const enter = async (corners: string[][], need: number) => {
      for (const [i, at] of corners.entries()) {
        if (i >= need) await panel.locator("[data-corner-add]").click();
        await panel.locator(`[data-corner="${i}"]`).click();
        for (const [axis, value] of at.entries())
          await panel
            .locator(`[data-k="mark-place"][data-axis="${axis}"]`)
            .fill(value);
      }
    };
    await enter(
      [
        ["-3", "0", "1"],
        ["-1", "0", "-1.5"],
        ["1", "0", "-1"],
        ["2", "0", "1"],
      ],
      2
    );
    await expect(panel.locator("[data-build-create]")).toBeEnabled();
    await panel.locator("[data-build-create]").scrollIntoViewIfNeeded();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-editor-build.png") });

    await panel.locator("[data-build-cancel]").click();
    await app.getByRole("button", { name: "追加", exact: true }).click();
    await app.locator('[data-add="build"]').click();
    await panel.locator('[data-k="build-form"]').selectOption("column");
    await panel.locator('[data-length="height"]').fill("0.8");
    await enter(
      [
        ["-1.5", "0", "-0.5"],
        ["1.5", "0", "-0.5"],
        ["1.5", "0", "-1.1"],
        ["-0.7", "0", "-1.1"],
        ["-0.7", "0", "-2.4"],
        ["-1.5", "0", "-2.4"],
      ],
      3
    );
    await panel.locator("[data-build-create]").click();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-editor-platform.png") });
  });

  test("実際の会場からステージを作る @shots", async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/edit");
    await login(page);
    await page.goto("/stages");
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-list.png") });
    await page.getByRole("link", { name: "実際の会場から作る" }).click();
    const setup = page.locator("[data-venue-setup]");
    await expect(setup).toHaveAttribute("data-ready", "true");
    const display = setup.locator('[data-kind="display"] [data-by="1"]');
    for (let i = 0; i < 3; i++) await display.click();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-outputs.png") });
    await setup.locator("[data-next]").click();
    await setup.locator('[data-open="1"]').click();
    await setup.locator('[data-k="gap"]').fill("40");
    await setup.locator('[data-open="2"]').click();
    await setup.locator('[data-k="to"]').selectOption("0");
    await setup.locator('[data-k="side"]').selectOption("above");
    await expect(setup.locator("[data-status]")).toHaveAttribute(
      "data-save-state",
      "saved"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-place.png") });

    await page.goto("/stages/new?start=venue");
    await expect(setup).toHaveAttribute("data-ready", "true");
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="flat"]').check();
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="solid"]').last().check();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-target.png") });
    await setup.locator("[data-next]").click();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-flat.png") });
    await page.goto("/stages/new?start=venue");
    await expect(setup).toHaveAttribute("data-ready", "true");
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="flat"]').check();
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator("[data-next]").click();
    await setup.locator('[data-open="1"]').click();
    await setup.locator('[data-k="lap"]').fill("60");
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-lap.png") });
    await page.goto("/stages/new?start=venue");
    await expect(setup).toHaveAttribute("data-ready", "true");
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="solid"]').check();
    await setup.locator("[data-next]").click();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-connect.png") });
    const forward = setup.locator("[data-forward]:visible");
    await forward.click();
    for (const [kind, piece, corners] of [
      ["wall", wall, [0, 1, 2, 3]],
      ["box", box, [0, 1, 4, 5]],
    ] as const) {
      await setup.locator(`[data-add-kind="${kind}"]`).click();
      for (const key of ["width", "height", "depth"] as const)
        if (key in piece)
          await setup
            .locator(`[data-things] [data-k="${key}"]`)
            .fill(
              String(((piece as Record<string, unknown>)[key] as number) * 100)
            );
      for (const n of corners) await match(page, n, hit(piece, n));
    }
    await expect(setup.locator("[data-result]")).toHaveAttribute(
      "data-state",
      "ok"
    );
    await expect(setup.locator("[data-status]")).toHaveAttribute(
      "data-save-state",
      "saved"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-align.png") });
    await forward.click();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-check.png") });

    // 机に直角に立てた板 2 枚と、大きさを測っていない箱。
    await page.goto("/stages/new?start=venue");
    await expect(setup).toHaveAttribute("data-ready", "true");
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="solid"]').check();
    await setup.locator("[data-next]").click();
    await forward.click();
    await setup.locator('[data-add-kind="corner"]').click();
    for (const [key, cm] of [
      ["width", "70"],
      ["depth", "60"],
      ["height", "45"],
      ["base", "70"],
    ] as const)
      await setup.locator(`[data-things] [data-k="${key}"]`).fill(cm);
    for (const n of [0, 1, 2]) await match(page, n, deskHit(boards, n));
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-corner.png") });
    for (const n of [3, 4, 5]) await match(page, n, deskHit(boards, n));
    await setup.locator('[data-add-kind="box"]').click();
    for (const n of [0, 1, 2, 3, 4, 5, 6])
      await match(page, n, deskHit(parcel, n));
    await expect(
      setup.locator('[data-things] [data-k="width"]')
    ).toHaveAttribute("placeholder", /\d/);
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-desk.png") });
    const [px, py] = deskHit(parcel, 2);
    await match(page, 2, [px + 90, py - 60]);
    await expect(setup.locator("[data-doubts]")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-doubt.png") });

    // 壁と床の境に、天井から投影する。
    await page.goto("/stages/new?start=venue");
    await expect(setup).toHaveAttribute("data-ready", "true");
    await setup.locator('[data-kind="projector"] [data-by="1"]').click();
    await setup.locator('[data-targets] [value="solid"]').check();
    await setup.locator("[data-next]").click();
    await forward.click();
    await setup.locator('[data-add-kind="floor"]').click();
    for (const [key, cm] of [
      ["width", "240"],
      ["height", "150"],
      ["depth", "160"],
    ] as const)
      await setup.locator(`[data-things] [data-k="${key}"]`).fill(cm);
    for (const n of [0, 1, 2, 3, 4, 5])
      await match(page, n, groundHit(ground, n));
    await settle(page);
    await page.screenshot({ path: shotPath("stage-venue-floor.png") });

    await page.goto("/stages/new?start=venue&projectors=1");
    const app = page.locator('[data-part="app"]');
    await expect(app).toHaveAttribute("data-ready", "true");
    for (const x of ["-1.8", "1.5"]) {
      await app.locator('[data-step="points"]').click();
      await app.locator('input[data-k="px"]').fill(x);
      await app.locator('input[data-k="pz"]').fill("-3");
    }
    await app.locator('[data-step="solids"]').click();
    await app.locator('[data-length="height"]').fill("1.4");
    await app.locator("[data-build-create]").click();
    await app.locator("button[data-projector]").click();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-editor-venue.png") });
  });

  test("会場でプロジェクタの設定を合わせる @shots", async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 1400 });
    await page.goto("/edit");
    await login(page);
    const response = await page.request.post("/api/stages", {
      headers: { Origin: WEB_ORIGIN },
      data: { name: "展示室", visibility: "unlisted", scene: exhibition },
    });
    expect(response.status()).toBe(201);
    await page.goto(`/stages/${(await response.json()).id}/edit`);
    const app = page.locator("[data-stage-editor]");
    await expect(app).toHaveAttribute("data-ready", "true");
    await app.locator("button[data-projector]").first().click();
    const panel = app.locator('[data-part="calibrate"]');
    await panel.locator("summary").first().click();
    const opened = page.waitForEvent("popup");
    await panel.locator("[data-output]").click();
    const output = await opened;
    await output.setViewportSize({ width: 960, height: 540 });
    const real: Optics = {
      pos: [-2.1, 2.7, 2.45],
      rot: [-0.4, -0.38, 0.02],
      throwRatio: 1.25,
      shiftV: 0.05,
      width: 1920,
      height: 1080,
    };
    const corners: Vec3[] = [
      [-1.8, 1.4, -3],
      [1.5, 1.6, -3],
      [1.5, 0.2, -3],
      [-0.15, 1.2, -1.15],
      [-1.35, 1.2, -1.15],
      [-0.15, 0, -1.15],
      [1, 0, -1.4],
    ];
    for (const [i, at] of corners.entries()) {
      if (i) await panel.locator("[data-match-add]").click();
      await panel.locator('[data-k="mark-way"]').selectOption("place");
      for (const [axis, n] of at.entries())
        await panel
          .locator(`[data-k="mark-place"][data-axis="${axis}"]`)
          .fill(String(n));
      for (const [axis, n] of project(real, at)!.entries())
        await panel
          .locator(`[data-k="match-px"][data-axis="${axis}"]`)
          .fill(String(Math.round(n) + ((i + axis) % 3) - 1));
      await panel.locator("[data-match-set]").click();
    }
    const apply = panel.locator("[data-calibrate-apply]");
    await expect(apply).toBeEnabled();
    await apply.scrollIntoViewIfNeeded();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-editor-calibrate.png") });
    await panel.locator('[data-k="pattern"]').selectOption("outline");
    await output.screenshot({ path: shotPath("stage-calibrate-output.png") });
  });

  test("ディスプレイを置く @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/edit");
    await login(page);
    const display = {
      kind: "display" as const,
      params: { w: 1.22, h: 0.685 },
      pos: [-0.75, 1.9, -0.9] as Vec3,
      pixels: [1920, 1080] as [number, number],
    };
    const response = await page.request.post("/api/stages", {
      headers: { Origin: WEB_ORIGIN },
      data: {
        name: "壁と画面の展示",
        visibility: "unlisted",
        scene: {
          ...exhibition,
          solids: [
            ...exhibition.solids.filter((s) => s.room || s.code === "A"),
            { ...display, code: "DP1", name: "横の画面" },
            {
              ...display,
              code: "DP2",
              name: "縦の画面",
              params: { w: 0.685, h: 1.22 },
              pos: [1.3, 1.1, -0.9],
              rot: [0, -20, 0],
              pixels: [1080, 1920],
            },
          ],
          projectors: exhibition.projectors.slice(0, 1),
        },
      },
    });
    expect(response.status()).toBe(201);
    const path = `/stages/${(await response.json()).id}`;
    await page.goto(path + "/edit");
    const app = page.locator("[data-stage-editor]");
    await expect(app).toHaveAttribute("data-ready", "true");
    await app.locator('button[data-code="DP2"]').click();
    await settle(page);
    await app.screenshot({ path: shotPath("stage-editor-display.png") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(path);
    await expect(page.locator("[data-stage-diagram]")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("stage-detail-display.png") });
  });

  test("採寸点に合わせて物の位置と向きを決める @shots", async ({
    browser,
  }, info) => {
    test.setTimeout(90000);
    const size = { width: 1280, height: 900 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: info.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const started = Date.now();
      await page.goto("/edit");
      await login(page);
      const response = await page.request.post("/api/stages", {
        headers: { Origin: WEB_ORIGIN },
        data: {
          name: "展示室の採寸",
          visibility: "unlisted",
          scene: {
            ...exhibition,
            solids: [
              ...exhibition.solids.filter((s) => s.room),
              {
                code: "A",
                name: "展示台",
                kind: "box",
                params: { w: 1, h: 0.9, d: 0.6 },
                pos: [-1.6, 0.45, 0.6],
              },
              {
                code: "B",
                name: "傾けた板",
                kind: "plane",
                params: { w: 1.6, h: 1 },
                pos: [-2.4, 1.2, -1.6],
              },
            ],
          },
        },
      });
      expect(response.status()).toBe(201);
      await page.goto("/stages/" + (await response.json()).id + "/edit");
      const app = page.locator('[data-part="app"]');
      await expect(app).toHaveAttribute("data-ready", "true");
      const panel = app.locator('[data-part="align"]');
      const survey = async (
        marks: [spot: string, ...at: string[]][],
        delay = 0
      ) => {
        for (const [i, [spot, ...at]] of marks.entries()) {
          await panel.locator(`[data-mark="${i}"]`).click();
          await panel.locator('[data-k="mark-spot"]').selectOption(spot);
          for (const [axis, value] of at.entries())
            await panel
              .locator(`[data-k="mark-place"][data-axis="${axis}"]`)
              .pressSequentially(value, { delay });
        }
      };
      await app.locator('button[data-code="B"]').click();
      await panel.getByText("採寸点から位置と向きを求める").click();
      await panel.locator('[data-k="turn"]').selectOption("free");
      // 幅 1.6 m・高さ 1 m の板を、右へ 30° 振って奥へ傾けた位置。
      await survey([
        ["左下", "-1.2", "0.5", "-1"],
        ["右下", "0.186", "0.5", "-1.8"],
        ["右上", "-0.114", "1.3", "-2.32"],
      ]);
      await panel.locator("[data-align-apply]").click();
      await panel.locator("[data-align-apply]").scrollIntoViewIfNeeded();
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor-align-tilt.png") });

      await app.locator('button[data-code="A"]').click();
      await settle(page);
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(400);
      await survey(
        [
          ["奥の左下", "1.2", "0", "0.8"],
          ["奥の右下", "2.012", "0", "1.409"],
        ],
        90
      );
      await expect(panel).toContainText("ずれの RMS");
      await panel.locator("[data-align-apply]").scrollIntoViewIfNeeded();
      await settle(page);
      await app.screenshot({ path: shotPath("stage-editor-align.png") });
      await page.waitForTimeout(700);
      await panel.locator("[data-align-apply]").click();
      await page.waitForTimeout(900);
      await saveMotion(page, info, {
        file: "stage-editor-align-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
    } finally {
      await context.close();
    }
  });
}
export const stages: ShotArea = { shots: SHOTS, scenes };
