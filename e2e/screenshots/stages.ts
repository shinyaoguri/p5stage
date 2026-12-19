import { expect, test } from "@playwright/test";
import { login } from "../helpers";
import { WEB_ORIGIN } from "../origins";
import { exhibition } from "../stage-example";
import { captureFor, settle, type ShotArea } from "./capture";

const SHOTS = [
  { file: "stage-list.png", caption: "公開ステージ一覧 A #1101" },
  { file: "stage-detail.png", caption: "出力の略図と操作を並べる詳細 B #1101" },
  { file: "stage-detail-mobile.png", caption: "390px のステージ詳細 #1101" },
  { file: "stage-view.webp", caption: "全体、客席、上からの切り替え #1101" },
  {
    file: "stage-editor.png",
    caption: "ステージエディタの展示室と3台の光 #1095",
  },
  {
    file: "stage-editor-narrow.png",
    caption: "390px のステージエディタ #1095",
  },
  {
    file: "stage-editor-motion.webp",
    caption: "プロジェクタを左右に動かしたときの光と影 #1095",
  },
] as const;
const { shotPath, saveMotion } = captureFor<typeof SHOTS>();
function scenes() {
  test("ステージ一覧と詳細 @shots", async ({ browser }, info) => {
    test.setTimeout(90000);
    const size = { width: 1180, height: 780 };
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
      let id = "";
      for (const [index, name] of [
        "柱と壁",
        "箱を重ねる",
        "展示室 · 白い箱",
      ].entries()) {
        const scene = {
          ...exhibition,
          solids:
            index === 0
              ? exhibition.solids.filter((s) => s.room || s.code === "D")
              : index === 1
                ? exhibition.solids.slice(0, 5)
                : exhibition.solids,
          projectors: exhibition.projectors.slice(0, index + 1),
        };
        const response = await page.request.post("/api/stages", {
          headers: { Origin: WEB_ORIGIN },
          data: { name, visibility: "public", scene },
        });
        expect(response.status()).toBe(201);
        id = (await response.json()).id;
      }
      await page.goto("/stages");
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
      for (const name of ["客席から", "上から", "全体"]) {
        await page.getByRole("button", { name, exact: true }).click();
        await page.waitForTimeout(550);
      }
      await saveMotion(page, info, { file: "stage-view.webp", from, clip });
      const narrow = await context.newPage();
      await narrow.setViewportSize({ width: 390, height: 844 });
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
      // 3D の動きは模型だけを切り出す。操作欄の文字は広い幅の静止画で見せる。
      await page.setViewportSize({ width: 970, height: 860 });
      await app.locator('[data-mode="1"]').click();
      await app.locator('button[data-code="PJ1"]').click();
      await settle(page);
      const clip = await app.locator('[data-part="viewport"]').boundingBox();
      if (!clip) throw new Error("模型を撮影できません");
      const from = (Date.now() - started) / 1000;
      await page.waitForTimeout(280);
      const x = app.locator('input[data-k="px"]');
      for (const value of ["-1.5", "0.5"]) {
        await x.fill(value);
        await x.press("Tab");
        await page.waitForTimeout(340);
      }
      await saveMotion(page, info, {
        file: "stage-editor-motion.webp",
        from,
        clip,
      });
      const narrow = await context.newPage();
      await narrow.setViewportSize({ width: 390, height: 844 });
      await narrow.goto("/stages/new");
      const small = narrow.locator('[data-part="app"]');
      await expect(small).toHaveAttribute("data-ready", "true");
      await settle(narrow);
      await small.screenshot({ path: shotPath("stage-editor-narrow.png") });
    } finally {
      await context.close();
    }
  });
}
export const stages: ShotArea = { shots: SHOTS, scenes };
