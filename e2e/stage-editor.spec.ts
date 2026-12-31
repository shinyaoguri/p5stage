import { expect, test, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";

import { login, loginAsSecondViewer } from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import {
  project,
  type Optics,
  type Pixel,
} from "../apps/web/src/lib/stages/calibrate";
import type { Vec3 } from "../apps/web/src/lib/stages/model";
const headers = { Origin: WEB_ORIGIN };
async function openEditor(
  page: Page,
  create = false,
  scene = exhibition
): Promise<Locator> {
  await page.goto("/edit");
  await login(page);
  if (create) await page.goto("/stages/new");
  else {
    const response = await page.request.post("/api/stages", {
      headers,
      data: { name: "展示室", visibility: "unlisted", scene },
    });
    expect(response.status()).toBe(201);
    await page.goto("/stages/" + (await response.json()).id + "/edit");
  }
  const app = page.locator('[data-part="app"]');
  await expect(app).toHaveAttribute("data-ready", "true");
  return app;
}
const part = (app: Locator, name: string) =>
  app.locator(`[data-part="${name}"]`);
const addButton = (app: Locator) =>
  app.getByRole("button", { name: "追加", exact: true });
async function addItem(app: Locator, kind: string) {
  await addButton(app).click();
  await part(app, "shelf").locator(`[data-add="${kind}"]`).click();
  await expect(part(app, "shelf")).toBeHidden();
}
const coverage = async (app: Locator) =>
  Number(await app.getAttribute("data-coverage"));
async function changeValue(app: Locator, key: string, value: string) {
  const input = part(app, "inspector").locator(`[data-k="${key}"]`);
  await input.fill(value);
  await input.press("Tab");
}
async function rename(app: Locator, name: string) {
  const input = app.locator('[data-control="name"]');
  await input.fill(name);
  await input.press("Tab");
}
const saveState = (app: Locator) => part(app, "save-state");
/** 変更が残らず保存されるのを待ち、今の版を返す。 */
async function saved(app: Locator) {
  // 変更は次のタスクで数えるので、その後の状態を見る。
  await app.evaluate(() => new Promise((done) => setTimeout(done)));
  await expect(saveState(app)).toHaveAttribute("data-save-state", "saved", {
    timeout: 10_000,
  });
  return Number(await app.getAttribute("data-version"));
}
const pointRow = (app: Locator, n: number) =>
  part(app, "tree").locator(`button[data-point="点${n}"]`);
const measured = (app: Locator) => part(app, "measure-result");
const distance = (app: Locator, n: number) =>
  part(app, "measure").locator(`[data-anchor="点${n}"]`);
const openMeasure = (app: Locator) =>
  part(app, "measure").getByText("距離から位置を求める").click();
/** 床の3点と、高さのある1点を置いた展示室 */
const measuredHall: typeof exhibition = {
  ...exhibition,
  points: [
    { code: "点1", name: "床のテープ", pos: [0, 0, 2] },
    { code: "点2", name: "柱の角", pos: [5, 0, 2] },
    { code: "点3", name: "壁の印", pos: [1, 0, -2] },
    { code: "点4", name: "梁の印", pos: [3, 2.6, -1] },
  ],
};

test.describe("ステージエディタの案 C (3D) (#906 / ADR 0151)", () => {
  test("外枠なしで窓の幅と高さを使い、リサイズに模型が追従する", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const viewport = part(app, "viewport");
    await part(app, "tree").locator('button[data-code="PJ1"]').click();
    for (const height of [640, 940]) {
      await page.setViewportSize({ width: 1280, height });
      await expect(app).toHaveCSS("border-width", "0px");
      expect(await app.boundingBox()).toEqual({
        x: 0,
        y: 0,
        width: 1280,
        height,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight)
      ).toBe(height);
      await expect(addButton(app)).toBeInViewport({ ratio: 1 });
      await expect(part(app, "pview-stage")).toBeInViewport({ ratio: 1 });
      await expect(
        part(app, "inspector").locator('[data-k="px"]')
      ).toBeVisible();
      const view = await viewport.boundingBox();
      expect(view!.y).toBe(44);
      expect(view!.y + view!.height).toBe(height);
    }
  });

  test("一覧から作成画面へ移ってもトップへ戻るロゴの位置と大きさが変わらない", async ({
    page,
  }) => {
    await page.goto("/edit");
    await login(page);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/stages");
      const mark = page.locator(".bar-logo .logo-mark");
      const before = await mark.boundingBox();
      await page.getByRole("link", { name: "自由に作る" }).click();
      await expect(page.locator('[data-part="app"]')).toBeVisible();
      await expect(page.locator(".site-header")).toHaveCount(0);
      await expect(page.locator(".bar-logo")).toHaveAttribute("href", "/");
      // 移った直後は帯の余白が当たる前のことがあるので、落ち着いた位置を比べる (#1202)。
      await expect.poll(() => mark.boundingBox()).toEqual(before);
      if (width === 390) {
        await expect(
          page.getByRole("link", { name: "ステージ一覧へ" })
        ).toHaveAttribute("href", "/stages");
        continue;
      }
      await expect(page.locator('[data-part="app"]')).toHaveAttribute(
        "data-ready",
        "true"
      );
      const info = page.getByRole("button", { name: "ステージエディタの情報" });
      await info.press("Enter");
      await expect(page.getByText(/限定公開は URL/)).toBeInViewport();
      await expect(page.getByText(/1ファイル20MB/)).toBeInViewport();
      await expect(
        page.getByRole("link", { name: "ソースコード" })
      ).toBeInViewport();
      await info.press("Escape");
      await expect(info).toHaveAttribute("aria-expanded", "false");
    }
  });

  test("名前と公開範囲は変えると保存され、公開する前には確かめる", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const name = app.getByRole("textbox", { name: "名前" });
    const visibility = app.getByRole("combobox", { name: "公開範囲" });
    await expect(
      app.getByRole("button", { name: "保存", exact: true })
    ).toHaveCount(0);
    // 名前は空にできない。
    await rename(app, " ");
    await expect(name).toHaveValue("展示室");
    await rename(app, "夜の展示室");
    await saved(app);
    const ask = page.getByRole("dialog", { name: "ステージを公開しますか" });
    await visibility.selectOption("public");
    await ask.getByRole("button", { name: "やめる" }).click();
    await expect(visibility).toHaveValue("unlisted");
    await saved(app);
    expect(await savedStage(page)).toMatchObject({
      name: "夜の展示室",
      visibility: "unlisted",
    });
    await visibility.selectOption("public");
    await ask.getByRole("button", { name: "公開する" }).click();
    await expect(ask).toBeHidden();
    expect(await saved(app)).toBe(1);
    await page.reload();
    await expect(name).toHaveValue("夜の展示室");
    await expect(visibility).toHaveValue("public");
    for (const width of [960, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      await visibility.selectOption("unlisted");
      await name.fill("光の展示室".repeat(8));
      expect((await part(app, "viewport").boundingBox())!.y).toBe(44);
      expect(await app.evaluate((el) => el.scrollWidth)).toBe(width);
    }
  });

  test("面ごとに、どのプロジェクタから何 % 当たるかが一覧と欄に出る", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const tree = part(app, "tree");

    expect(await saved(app)).toBe(1);
    // 奥の壁には何台もの光が当たる。手前の物の影で当たらない面もある。
    const back = tree.locator('button[data-face][data-code="奥"]');
    await expect(
      back.locator(".se-chip[data-projector]").first()
    ).toBeVisible();
    await expect(tree.locator(".se-chip-none").first()).toBeVisible();

    await back.click();
    await expect(back).toHaveAttribute("aria-pressed", "true");
    const hits = part(app, "inspector").locator('[data-part="hits"] li');
    await expect(hits.first()).toBeVisible();
    expect(await hits.count()).toBeGreaterThanOrEqual(2);

    await app.press("Escape");
    await expect(back).toHaveAttribute("aria-pressed", "false");
  });

  test("シーンの種類と面をキーで開閉し、選んだ面から立体に戻れる", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const tree = part(app, "tree");
    const solids = tree.locator("summary").filter({ hasText: "立体" });
    const box = tree.locator('[data-solid][data-code="A"]');
    await solids.press("Enter");
    await expect(box).toBeHidden();
    await solids.press("Enter");
    const toggle = tree.locator('[data-toggle="A"]');
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toBeFocused();
    const face = tree.locator("button.se-row-face").first();
    await face.press("Enter");
    await expect(face).toHaveAttribute("aria-pressed", "true");
    await part(app, "inspector").locator("[data-up]").click();
    await expect(box).toHaveAttribute("aria-pressed", "true");
    await toggle.press("Enter");
    await expect(face).toBeHidden();
  });

  test("位置と向きを先に表示し、再計算しても詳細と出力の内訳を維持する", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const tree = part(app, "tree");
    const inspector = part(app, "inspector");
    await tree.locator('[data-code="PJ2"]').click();
    await expect(inspector.locator("input:visible").first()).toHaveAttribute(
      "data-k",
      "px"
    );
    await expect(inspector.locator('[data-k="yaw"]')).toBeVisible();
    const lens = inspector.locator('[data-k="throw"]');
    await expect(lens).toBeHidden();
    await expect(inspector.locator('[data-k="width"]')).toBeHidden();
    await expect(app.locator('[data-pv="1"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(part(app, "pview-list")).toBeHidden();
    await app.locator("summary").filter({ hasText: "投影面の内訳" }).click();
    await inspector.locator("summary").filter({ hasText: "レンズ" }).click();
    const before = await coverage(app);
    await lens.fill("1.25");
    await lens.press("Tab");
    await expect.poll(() => coverage(app)).toBeGreaterThan(before);
    await expect(lens).toBeVisible();
    await expect(part(app, "pview-list")).toBeVisible();
    await inspector.locator("summary").filter({ hasText: "解像度" }).click();
    await inspector.locator('[data-k="res"]').selectOption("1280×800");
    await expect(inspector.locator('[data-k="width"]')).toBeVisible();
    await expect(part(app, "pview-res")).toHaveText("1280×800");
    await expect(lens).toHaveValue("1.25");
    const firstOutput = app.locator('[data-pv="0"]');
    await firstOutput.press("Enter");
    await expect(part(app, "pview-res")).toHaveText("1920×1080");
    await expect(firstOutput).toBeFocused();
    await expect(tree.locator('[data-code="PJ2"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  test("移動と回転をボタンとキーで切り替え、客席では移動だけを使う", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const tools = part(app, "gizmo-modes");
    const move = tools.locator('[data-gizmo="translate"]');
    const rotate = tools.locator('[data-gizmo="rotate"]');
    await expect(tools).toBeVisible();
    const initial = await tools.boundingBox();
    await expect(rotate).toBeDisabled();
    await app.locator('button[data-code="A"]').click();
    await expect(part(app, "placement-name")).toContainText("大きい箱");
    expect(await tools.boundingBox()).toEqual(initial);
    if (await part(app, "fallback").isVisible()) return;
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await rotate.click();
    await expect(rotate).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("w");
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("e");
    await expect(rotate).toHaveAttribute("aria-pressed", "true");
    await tools.getByRole("button", { name: "選択", exact: true }).click();
    await expect(rotate).toHaveAttribute("aria-pressed", "false");
    await expect(part(app, "tool-hint")).toContainText("選択");
    await page.keyboard.press("e");
    await expect(rotate).toHaveAttribute("aria-pressed", "true");
    await app.locator("button[data-seat]").click();
    await page.keyboard.press("e");
    await expect(rotate).toBeDisabled();
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await changeValue(app, "px", "1");
    await part(app, "reset-placement").click();
    expect(await saved(app)).toBe(1);
    await app.locator('button[data-code="奥"]').click();
    await expect(move).toBeDisabled();
    await expect(rotate).toBeDisabled();
    expect(await tools.boundingBox()).toEqual(initial);
  });

  test("四隅の道具から選択物に寄り、軸と投影視点を切り替えても配置は変わらない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    if (await part(app, "fallback").isVisible()) return;
    const views = part(app, "views");
    const focus = part(app, "frame-selection");
    const home = part(app, "home");
    const axes = part(app, "axes");
    const hint = part(app, "view-hint");
    await expect(focus).toBeDisabled();
    await app.locator('button[data-code="A"]').click();
    const bounds = (await part(app, "viewport").boundingBox())!;
    const midX = bounds.x + bounds.width / 2,
      midY = bounds.y + bounds.height / 2;
    for (const [el, right, bottom] of [
      [part(app, "gizmo-modes"), false, false],
      [axes, true, false],
      [hint, false, true],
      [home, true, true],
    ] as const) {
      const b = (await el.boundingBox())!;
      expect(b.x > midX).toBe(right);
      expect(b.y > midY).toBe(bottom);
    }
    await expect(
      part(app, "inspector").getByRole("button", { name: "配置を戻す" })
    ).toBeDisabled();
    await page.keyboard.press("f");
    await expect(views).toHaveValue("focus");
    await axes.getByRole("button", { name: "X軸", exact: false }).click();
    await expect(views).toHaveValue("x");
    await axes.locator('[data-axis="x"]').press("Enter");
    await expect(views).toHaveValue("-x");
    await views.selectOption("p1");
    await expect(app.locator('[data-pv="1"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await app.locator('button[data-code="奥"]').click();
    await focus.click();
    await expect(views).toHaveValue("focus");
    await home.click();
    await expect(views).toHaveValue("all");
    expect(await saved(app)).toBe(1);
  });

  test("斜め45度から見てX軸とZ軸が重なるときも両方のボタンを押せる", async ({
    page,
  }) => {
    const scene = structuredClone(exhibition);
    scene.projectors[0]!.target = [0, 2.85, 0];
    const app = await openEditor(page, false, scene);
    if (await part(app, "fallback").isVisible()) return;
    const views = part(app, "views");
    for (const axis of ["x", "z"]) {
      await views.selectOption("p0");
      const button = app.locator(`[data-axis="${axis}"]`);
      expect(
        await button.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
          );
        })
      ).toBe(true);
      await button.click();
      await expect(views).toHaveValue(new RegExp(`^-?${axis}$`));
    }
  });

  test("視点を戻すとドラッグ直後でも初期表示になり、選択と配置は変わらない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    if (await part(app, "fallback").isVisible()) return;
    await app.locator('button[data-code="PJ1"]').click();
    const home = app.getByRole("button", { name: "視点を戻す" });
    await expect(home).toBeVisible();
    const canvas = part(app, "canvas");
    const box = (await canvas.boundingBox())!;
    const x = box.x + 45,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 95, y + 50, { steps: 4 });
    await page.mouse.up();
    await expect(part(app, "views")).toHaveValue("free");
    await home.click();
    await expect(part(app, "views")).toHaveValue("all");
    expect(await saved(app)).toBe(1);
    await changeValue(app, "px", "0.75");
    await part(app, "views").selectOption("top");
    await home.click();
    await expect(part(app, "inspector").locator('[data-k="px"]')).toHaveValue(
      "0.75"
    );
    expect(await saved(app)).toBeGreaterThan(1);
  });

  test("配置を戻すと、保存した後でも開いたときの所に戻り、他の設定は保つ", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await app.locator('button[data-code="PJ1"]').click();
    const reset = part(app, "reset-placement");
    const x = part(app, "inspector").locator('[data-k="px"]');
    const yaw = part(app, "inspector").locator('[data-k="yaw"]');
    await expect(reset).toBeDisabled();
    const before = await yaw.inputValue();
    const leavingWarns = () =>
      page.evaluate(
        () =>
          !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
      );
    // 数値を打っている途中だけは、離れる前に確かめる。
    await yaw.fill("1");
    expect(await leavingWarns()).toBe(true);
    await changeValue(app, "yaw", "10");
    await changeValue(app, "px", "1");
    await saved(app);
    expect(await leavingWarns()).toBe(false);
    await part(app, "inspector")
      .locator("summary")
      .filter({ hasText: "レンズ" })
      .click();
    await changeValue(app, "throw", "1.45");
    await reset.click();
    await expect(yaw).toHaveValue(before);
    await expect(x).toHaveValue("-2.30");
    await expect(
      part(app, "inspector").locator('[data-k="throw"]')
    ).toHaveValue("1.45");
    await expect(reset).toBeDisabled();
    await saved(app);
    expect((await savedStage(page)).scene.projectors[0]).toMatchObject({
      pos: exhibition.projectors[0]!.pos,
      throwRatio: 1.45,
    });
  });

  test("保存できない間は理由と手元への書き出しを出し、通ると消える", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const download = app.getByRole("button", { name: "ダウンロード" });
    await expect(download).toBeHidden();
    await page.route("**/api/stages/*", (route) => route.abort());
    await rename(app, "夜の展示室");
    await expect(saveState(app)).toHaveAttribute("data-save-state", "failed");
    await expect(saveState(app)).toContainText("オフライン");
    await expect(download).toBeVisible();
    await expect(app.locator('[data-control="cast"]')).toBeVisible();
    await page.unroute("**/api/stages/*");
    await saveState(app).getByRole("button", { name: "再試行" }).click();
    await saved(app);
    await expect(download).toBeHidden();
    expect((await savedStage(page)).name).toBe("夜の展示室");
  });

  test("保存の返事だけが届かなくても、別の画面の変更と取り違えない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await page.route(
      "**/api/stages/*",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 }
    );
    await rename(app, "夜の展示室");
    await expect(saveState(app)).toHaveAttribute("data-save-state", "failed");
    await rename(app, "朝の展示室");
    await saved(app);
    expect((await savedStage(page)).name).toBe("朝の展示室");
  });

  test("編集できる最小サイズでも配置を戻せて、追加自体は取り消さない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await page.setViewportSize({ width: 960, height: 540 });
    await addItem(app, "box");
    const x = part(app, "inspector").locator('[data-k="px"]');
    const start = await x.inputValue();
    await changeValue(app, "px", "4");
    await changeValue(app, "ry", "45");
    const reset = part(app, "reset-placement");
    await reset.click();
    await expect(x).toHaveValue(start);
    await expect(part(app, "inspector").locator('[data-k="ry"]')).toHaveValue(
      "0"
    );
    expect(await saved(app)).toBeGreaterThan(1);
    await expect(reset).toBeDisabled();
    const tools = part(app, "gizmo-modes");
    if (await part(app, "fallback").isVisible()) return;
    await expect(tools).toBeInViewport({ ratio: 1 });
    await expect(part(app, "home")).toBeInViewport({ ratio: 1 });
    await expect(part(app, "canvas")).toHaveCSS("width", "448px");
  });

  test("プロジェクタを動かすと当たり方を計算し直し、投影に効く変更として版が進む", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const pj = part(app, "tree").locator('button[data-code="PJ1"]');
    await pj.click();
    await expect(pj).toHaveAttribute("aria-pressed", "true");

    const before = await coverage(app);
    const x = part(app, "inspector").locator('input[data-k="px"]');
    await x.fill("-1.5");
    await x.dispatchEvent("change");
    await expect.poll(() => coverage(app)).toBeGreaterThan(before);

    expect(await saved(app)).toBeGreaterThan(1);
    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    await pj.click();
    await expect(x).toHaveValue("-1.50");
  });

  test("客席の目安は見た目だけの変更で、保存しても版は進まない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await part(app, "tree").locator("button[data-seat]").click();
    const first = part(app, "inspector").locator("input[data-k]").first();
    await first.fill("0.5");
    await first.dispatchEvent("change");

    expect(await saved(app)).toBe(1);
    expect((await savedStage(page)).revision).toBeGreaterThan(1);
  });

  test("追加メニューで立体を足し、Delete で消せる。部屋の面は消えない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const tree = part(app, "tree");
    const solids = tree.locator("button[data-solid]");
    const count = await solids.count();

    await addButton(app).press("Enter");
    await expect(part(app, "shelf")).toBeInViewport();
    await addButton(app).press("Escape");
    await expect(part(app, "shelf")).toBeHidden();
    await tree.locator("summary").filter({ hasText: "立体" }).click();
    await addItem(app, "box");
    await expect(solids).toHaveCount(count + 1);
    const added = solids.last();
    await expect(added).toHaveAttribute("aria-pressed", "true");
    await expect(added).toBeInViewport();
    expect(await saved(app)).toBeGreaterThan(1);

    await added.press("Delete");
    await expect(solids).toHaveCount(count);

    const back = tree.locator('button[data-face][data-code="奥"]');
    await back.click();
    await back.press("Delete");
    await expect(back).toBeVisible();
  });

  /** 履歴の操作と、1 つの操作が 1 回で戻るかの確かめ。 */
  async function historyOf(app: Locator, page: Page) {
    const { scene } = await savedStage(page);
    const [undo, redo] = ["元に戻す", "やり直す"].map((name) =>
      app.getByRole("button", { name, exact: true })
    ) as [Locator, Locator];
    const rows = part(app, "tree").locator(".se-row:not([data-face])");
    const codes = () =>
      rows.evaluateAll((all) =>
        all.map((row) => (row as HTMLElement).dataset.code)
      );
    const pick = (code: string) =>
      part(app, "tree").locator(`.se-row[data-code="${code}"]`).first();
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    const first = await codes();

    /** 1 つの操作が 1 回で戻り、やり直せて、戻すと保存した形と同じになる。 */
    const roundTrip = async (act: () => Promise<unknown>) => {
      await act();
      await expect(undo).toBeEnabled();
      const changed = await codes();
      await undo.click();
      await expect(undo).toBeDisabled();
      expect(await codes()).toEqual(first);
      await redo.click();
      await expect(redo).toBeDisabled();
      expect(await codes()).toEqual(changed);
      await undo.click();
      await saved(app);
      expect((await savedStage(page)).scene).toMatchObject(scene);
    };
    return { undo, redo, codes, first, pick, roundTrip };
  }

  test("足した物と消した物を 1 回で戻せてやり直せ、戻しきると開いたときの形で残る (#1503)", async ({
    page,
  }) => {
    const app = await openEditor(page, false, measuredHall);
    const { pick, roundTrip } = await historyOf(app, page);
    await roundTrip(() => addItem(app, "box"));
    await roundTrip(() => addItem(app, "room"));
    await roundTrip(() => addItem(app, "display"));
    await roundTrip(() => addItem(app, "projector"));
    await roundTrip(() => addItem(app, "point"));
    for (const code of ["PJ1", "A", "点2", "部屋"]) {
      await roundTrip(async () => {
        await pick(code).click();
        await pick(code).press("Delete");
      });
    }
  });

  test("動かした物と寸法を 1 回で戻せてやり直せ、選んだ物はそのまま (#1503)", async ({
    page,
  }) => {
    const app = await openEditor(page, false, measuredHall);
    const { undo, redo, codes, first, pick, roundTrip } = await historyOf(
      app,
      page
    );
    const field = (key: string) =>
      part(app, "inspector").locator(`[data-k="${key}"]`);
    // 選んでいる物は、戻しても選んだままで、欄の値も戻る。
    await pick("PJ1").click();
    const [x, yaw] = [
      await field("px").inputValue(),
      await field("yaw").inputValue(),
    ];
    await roundTrip(() => changeValue(app, "yaw", "10"));
    await changeValue(app, "px", "1");
    await changeValue(app, "yaw", "10");
    await pick("PJ1").press("Control+z");
    await expect(field("yaw")).toHaveValue(yaw);
    await expect(field("px")).toHaveValue("1.00");
    await pick("PJ1").press("Control+z");
    await expect(field("px")).toHaveValue(x);
    await pick("PJ1").press("Control+Shift+z");
    await expect(field("px")).toHaveValue("1.00");
    await undo.click();

    await pick("部屋").click();
    await roundTrip(() => changeValue(app, "w", "9"));
    await pick("A").click();
    await roundTrip(() => changeValue(app, "ry", "15"));
    await pick("客").click();
    await roundTrip(() => changeValue(app, "px", "1"));

    // 戻してから変えると、やり直せる分は無くなる。残した形は、開き直しても同じ。
    await addItem(app, "box");
    await undo.click();
    await pick("点1").click();
    await changeValue(app, "px", "0.5");
    await expect(redo).toBeDisabled();
    // 動かしただけのプロジェクタの向きは、開き直しても変わらない。
    await pick("PJ1").click();
    await changeValue(app, "px", "1");
    await saved(app);
    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    expect(await codes()).toEqual(first);
    await expect(undo).toBeDisabled();
    await pick("PJ1").click();
    await expect(field("px")).toHaveValue("1.00");
    await expect(field("yaw")).toHaveValue(yaw);
  });

  test("描画に追われて続けて届いた 2 つの変更も、1 つずつ戻る (#1557)", async ({
    page,
  }) => {
    const app = await openEditor(page, false, measuredHall);
    const { undo, pick } = await historyOf(app, page);
    await pick("PJ1").click();
    const field = (key: string) =>
      part(app, "inspector").locator(`[data-k="${key}"]`);
    const x = await field("px").inputValue();
    const yaw = await field("yaw").inputValue();
    // タイマーが動く前に、次の変更が届く形。
    await part(app, "inspector").evaluate((panel) => {
      for (const [key, value] of [
        ["px", "1"],
        ["yaw", "10"],
      ]) {
        const input = panel.querySelector<HTMLInputElement>(
          `[data-k="${key}"]`
        )!;
        input.value = value!;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await undo.click();
    await expect(field("yaw")).toHaveValue(yaw);
    await expect(field("px")).toHaveValue("1.00");
    await undo.click();
    await expect(field("px")).toHaveValue(x);
    await expect(undo).toBeDisabled();
  });

  test("表示方法を当たり方に切り替えたときだけ凡例が出る", async ({ page }) => {
    const app = await openEditor(page);
    const modes = part(app, "modes");
    await modes.selectOption("1");
    await expect(modes).toHaveValue("1");
    await expect(part(app, "legend")).toBeVisible();

    await modes.selectOption("2");
    await expect(modes).toHaveValue("2");
    await expect(part(app, "legend")).toBeHidden();
  });

  test("サンプルの映像に替えると動き、出力の色に戻すと元の絵に戻る (#1633)", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const modes = part(app, "modes");
    const model = part(app, "model-view");
    const looks = async () => (await model.screenshot()).toString("base64");
    const outputs = await looks();
    await modes.selectOption({ label: "▶ 波紋" });
    const ringing = await looks();
    expect(ringing).not.toBe(outputs);
    await expect.poll(looks).not.toBe(ringing);
    await modes.selectOption({ label: "出力の色" });
    await expect.poll(looks).toBe(outputs);
  });

  test("初回の場面は部屋とプロジェクタ 1 台で始まり、触るまでは作らず、触ると作って保存する", async ({
    page,
  }) => {
    const app = await openEditor(page, true);
    await expect(part(app, "title")).toHaveText("ステージを作る");
    const tree = part(app, "tree");
    await expect(tree.locator("button[data-projector]")).toHaveCount(1);
    await expect(tree.locator("button[data-solid]")).toHaveCount(0);
    // 選んで見るだけでは作らない。
    await tree.locator("button[data-projector]").click();
    await expect(saveState(app)).toBeHidden();
    await expect(app).not.toHaveAttribute("data-version");

    await addItem(app, "box");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect(await saved(app)).toBe(1);
    await expect(saveState(app)).toBeVisible();
    await expect(part(app, "title")).toHaveText("ステージを編集");
  });

  test("幅と高さがそろうまで案内だけを出し、960 × 540 で初めて模型を読み込む", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/edit");
    await login(page);
    const sceneScripts: string[] = [];
    page.on("request", (r) => {
      if (
        r.resourceType() === "script" &&
        /\/(stage-editor-scene|three|mesh)\./.test(r.url())
      )
        sceneScripts.push(r.url());
    });
    await page.goto("/stages/new");
    const app = page.locator("[data-stage-editor]");
    const guide = part(app, "size-guide");
    for (const [width, height] of [
      [320, 680],
      [959, 900],
      [960, 539],
      [1024, 500],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(guide).toBeVisible();
      await expect(guide).toContainText(/960.*540/);
      await expect(guide.getByRole("link")).toHaveAttribute("href", "/stages");
      await expect(part(app, "viewport")).toBeHidden();
      await expect(
        app.getByRole("button", { name: "保存", exact: true })
      ).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBe(width);
    }
    await expect(app.locator("canvas")).toHaveCount(0);
    expect(sceneScripts).toEqual([]);
    await page.setViewportSize({ width: 960, height: 540 });
    await expect(guide).toBeHidden();
    await expect(app).toHaveAttribute("data-ready", "true");
    expect(sceneScripts).toContainEqual(
      expect.stringContaining("stage-editor-scene")
    );
    await expect(part(app, "viewport")).toBeVisible();
    await rename(app, "展示室");
    await expect(page).toHaveURL(/stages\/[^/]+\/edit$/);
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(guide.getByRole("link")).toHaveAttribute(
      "href",
      new URL(page.url()).pathname.replace(/\/edit$/, "")
    );
  });

  test("タブレットを縦にしてから横に戻すと入力と選択を保ち、続きも保存できる", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const app = await openEditor(page);
    const path = new URL(page.url()).pathname.replace(/\/edit$/, "");
    const guide = part(app, "size-guide");
    const name = app.getByRole("textbox", { name: "名前" });
    await name.fill("調整中の展示室");
    await app.locator('button[data-code="PJ1"]').click();
    await changeValue(app, "px", "-1.25");
    const has3D = await part(app, "canvas").isVisible();
    if (has3D) await part(app, "views").selectOption("top");
    await addButton(app).click();
    await expect(part(app, "shelf")).toBeVisible();
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(guide).toBeVisible();
    await expect(guide.getByText(/再開/)).toBeVisible();
    await expect(guide.getByRole("link")).toHaveAttribute("href", path);
    await expect(part(app, "shelf")).toBeHidden();
    await expect(part(app, "tree")).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(guide).toBeHidden();
    await expect(name).toHaveValue("調整中の展示室");
    if (has3D) await expect(part(app, "views")).toHaveValue("top");
    await expect(part(app, "inspector").locator('[data-k="px"]')).toHaveValue(
      "-1.25"
    );
    await expect(part(app, "shelf")).toBeHidden();
    await changeValue(app, "py", "2");
    await saved(app);
    const { name: kept, scene } = await savedStage(page);
    expect(kept).toBe("調整中の展示室");
    expect(scene.projectors[0].pos.slice(0, 2)).toEqual([-1.25, 2]);
  });

  test("狭い画面から編集や複製を開くと元のステージの詳細に戻れる", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/edit");
    await login(page);
    const response = await page.request.post("/api/stages", {
      headers,
      data: { name: "展示室", visibility: "unlisted", scene: exhibition },
    });
    const id = (await response.json()).id;
    for (const url of ["/stages/" + id + "/edit", "/stages/new?from=" + id]) {
      await page.goto(url);
      const guide = page.locator('[data-part="size-guide"]');
      await expect(guide).toBeVisible();
      await expect(page.locator("canvas")).toHaveCount(0);
      await guide.getByRole("link").click();
      await expect(page).toHaveURL("/stages/" + id);
      await expect(page.locator("[data-stage-diagram]")).toHaveAttribute(
        "data-ready",
        "true"
      );
    }
  });

  test("three.js はステージの画面でだけ読み込み、ほかのページには配らない", async ({
    page,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto("/edit");
    await page.waitForLoadState("networkidle");
    expect(
      requested.filter((url) => url.includes("stage-editor-scene"))
    ).toEqual([]);
  });
});

const savedStage = async (page: Page) => {
  const path = new URL(page.url()).pathname.replace(/\/edit$/, "");
  return (await page.request.get("/api" + path)).json();
};
const roomRow = (app: Locator, code = "部屋") =>
  part(app, "tree").locator(`button[data-room="${code}"]`);

test.describe("部屋の追加・編集・削除 (#1124)", () => {
  test("教室の寸法に直して6面をそろえ、保存と複製の後も寸法・面・中の物が保たれる", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const status = part(app, "status");
    const inspector = part(app, "inspector");
    const value = (key: string) => inspector.locator(`[data-k="${key}"]`);
    const notes = part(app, "room-notes");
    const before = await savedStage(page);
    // 開くだけでは変更にならない。寸法は前からある3面から読む。
    expect(before.scene.rooms).toBeUndefined();
    expect(await saved(app)).toBe(1);
    await roomRow(app).click();
    await expect(value("w")).toHaveValue("8.00");
    await expect(value("d")).toHaveValue("6.00");
    await expect(value("h")).toHaveValue("3.00");
    await expect(value("px")).toHaveValue("-4.00");
    await expect(notes).toBeEmpty();

    // 欄を作り直さないので、Tab だけで続けて入力できる。
    await value("w").fill("5.4");
    await value("w").press("Tab");
    await expect(value("d")).toBeFocused();
    await value("d").fill("4.2");
    await value("d").press("Tab");
    await expect(value("h")).toBeFocused();
    await value("h").fill("2.7");
    await value("h").press("Tab");
    await expect(notes).toContainText("PJ 1");
    await expect(notes).not.toContainText("大きい箱");
    for (const bad of ["0", "-3", "1001", ""]) {
      await changeValue(app, "w", bad);
      await expect(value("w")).toHaveValue("5.40");
      await expect(status).toContainText("0.05〜1000 m");
    }
    for (const side of ["front", "right", "ceiling"])
      await inspector.locator(`[data-room-side="${side}"]`).check();
    await expect(part(app, "tree").locator("button.se-room")).toHaveCount(6);
    await saved(app);

    const { scene, shapeVersion } = await savedStage(page);
    expect(shapeVersion).toBe(2);
    expect(scene.rooms).toEqual([
      {
        code: "部屋",
        w: 5.4,
        d: 4.2,
        h: 2.7,
        pos: [-4, 0, -3],
        faces: {
          back: "奥",
          left: "左",
          floor: "床",
          front: "手前",
          right: "右",
          ceiling: "天井",
        },
      },
    ]);
    // 残る面の識別子と、部屋でない物の位置・大きさは変わらない。
    const others = (x: typeof scene) =>
      x.solids.filter((s: { room: boolean }) => !s.room);
    expect(others(scene)).toEqual(others(before.scene));
    expect(scene.projectors).toEqual(before.scene.projectors);

    const id = new URL(page.url()).pathname.split("/")[2];
    await page.goto("/stages/new?from=" + id);
    await expect(app).toHaveAttribute("data-ready", "true");
    await roomRow(app).click();
    await expect(value("d")).toHaveValue("4.20");
    await rename(app, "写し");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect(page.url()).not.toContain(id!);
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("面を外すと光が後ろへ届き、付け直すと元の模型に戻る", async ({
    page,
  }) => {
    const scene = structuredClone(exhibition);
    // 奥の壁の後ろに、同じ向きの大きな板を置く。
    scene.solids = [
      ...scene.solids.slice(0, 3),
      {
        code: "A",
        name: "外の板",
        kind: "plane",
        params: { w: 12, h: 8 },
        pos: [0, 3, -6],
      },
    ];
    const app = await openEditor(page, false, scene);
    const before = await savedStage(page);
    const panel = part(app, "tree").locator(
      'button[data-solid][data-code="A"]'
    );
    const back = part(app, "inspector").locator('[data-room-side="back"]');
    const previews = part(app, "pview-list");
    await expect(panel.locator(".se-chip-none")).toBeVisible();
    await expect(previews).toContainText("奥");
    await roomRow(app).click();
    await back.uncheck();
    await expect(panel.locator(".se-chip").first()).toBeVisible();
    await expect(previews).toContainText("A");
    await expect(previews).not.toContainText("奥");
    expect(await saved(app)).toBeGreaterThan(1);
    await back.check();
    await expect(panel.locator(".se-chip-none")).toBeVisible();
    await saved(app);
    expect((await savedStage(page)).scene).toMatchObject(before.scene);

    // 床だけを残すと、最後の面は外せない。高さは面に影響しないので版も進まない。
    for (const side of ["back", "left"])
      await part(app, "inspector")
        .locator(`[data-room-side="${side}"]`)
        .uncheck();
    await expect(
      part(app, "inspector").locator('[data-room-side="floor"]')
    ).toBeDisabled();
    const version = await saved(app);
    await changeValue(app, "h", "4");
    expect(await saved(app)).toBe(version);
    await page.reload();
    await roomRow(app).click();
    await expect(part(app, "inspector").locator('[data-k="h"]')).toHaveValue(
      "4.00"
    );
  });

  test("部屋を消しても独立した物は残り、空のままでは保存できず、足し直した部屋は別の物になる", async ({
    page,
  }) => {
    const app = await openEditor(page, true);
    const tree = part(app, "tree");
    await roomRow(app).click();
    await roomRow(app).press("Delete");
    await expect(part(app, "room")).toContainText("部屋を置けます");
    await expect(part(app, "facecount")).toHaveText("0 面");
    await expect(saveState(app)).toContainText("部屋か立体を追加");
    await expect(tree.locator("button[data-projector]")).toHaveCount(1);

    await addItem(app, "wall");
    await addItem(app, "box");
    await saved(app);
    expect((await savedStage(page)).scene.rooms).toEqual([]);
    await page.reload();
    await expect(tree.locator("button[data-solid]")).toHaveCount(2);
    await expect(tree.locator("button[data-room]")).toHaveCount(0);

    await addItem(app, "room");
    await expect(roomRow(app)).toHaveAttribute("aria-pressed", "true");
    await addItem(app, "room");
    await saved(app);
    // 部屋を消してすぐ足しても、消した面の識別子は使わない。
    await roomRow(app).click();
    await app.getByRole("button", { name: "部屋を削除" }).click();
    await expect(roomRow(app)).toHaveCount(0);
    await expect(roomRow(app, "部屋2")).toBeVisible();
    await addItem(app, "room");
    await expect(roomRow(app, "部屋3")).toBeVisible();
    await saved(app);
    const { scene } = await savedStage(page);
    expect(scene.solids.map((s: { code: string }) => s.code)).toEqual([
      "A",
      "B",
      "奥2",
      "左2",
      "床2",
      "奥3",
      "左3",
      "床3",
    ]);
    // 並べて置き、重ねない。
    const [first, second] = scene.rooms;
    expect(second.pos[0]).toBeGreaterThan(first.pos[0] + first.w);
  });

  test("部屋は隅の位置で動かして戻せ、面からは部屋を選び直せる", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const before = await savedStage(page);
    await part(app, "tree").locator('button[data-code="左"]').click();
    await part(app, "inspector").locator("[data-up]").click();
    await expect(roomRow(app)).toHaveAttribute("aria-pressed", "true");
    await changeValue(app, "px", "-5");
    expect(await saved(app)).toBeGreaterThan(1);
    await part(app, "reset-placement").click();
    await expect(part(app, "inspector").locator('[data-k="px"]')).toHaveValue(
      "-4.00"
    );
    await saved(app);
    expect((await savedStage(page)).scene).toMatchObject(before.scene);
    if (await part(app, "fallback").isVisible()) return;
    const tools = part(app, "gizmo-modes");
    await expect(tools.locator('[data-gizmo="translate"]')).toBeEnabled();
    await expect(tools.locator('[data-gizmo="rotate"]')).toBeDisabled();
    await part(app, "frame-selection").click();
    await expect(part(app, "views")).toHaveValue("focus");
  });
});

/** 要素に実際に描かれた画素のうち、条件に合う色の割合。 */
async function shareOf(
  target: Locator,
  match: (r: number, g: number, b: number) => boolean
) {
  const { data, info } = await sharp(await target.screenshot())
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels)
    if (match(data[i]!, data[i + 1]!, data[i + 2]!)) n++;
  return n / (info.width * info.height);
}

test.describe("壁や板の裏から当たる光 (#1201)", () => {
  // 「当たり方」の表示では、1 台の光が届く面がプロジェクタの色 (緑がかった主色) になり、
  // 届かない面が赤い縞になる。
  const lit = (app: Locator) =>
    shareOf(part(app, "canvas"), (r, g, b) => g > r * 1.25 && b > r * 1.1);
  // 出力プレビューの地は --ink。面があれば明るい色が載る。
  const shown = (app: Locator) =>
    shareOf(part(app, "pview-stage"), (r, g, b) => Math.max(r, g, b) > 45);
  const chips = (app: Locator, code: string) =>
    part(app, "tree").locator(`button[data-code="${code}"] .se-chip`);

  const projector = {
    target: [0, 1.5, -3] as [number, number, number],
    width: 1920,
    height: 1080,
    throwRatio: 1.3,
    mount: "天井・正面",
  };
  const room = exhibition.solids.filter((s) => s.room);

  test("板の裏にあるプロジェクタの光は、割合・3D の影・出力プレビューのどれでも先へ届かない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, {
      ...exhibition,
      solids: [
        ...room,
        {
          code: "A",
          name: "仕切り",
          kind: "plane",
          params: { w: 8, h: 3 },
          pos: [0, 1.5, 1.2],
          rot: [0, 180, 0],
        },
      ],
      projectors: [{ ...projector, pos: [0, 2.6, 2.4] }],
    });
    await part(app, "modes").selectOption("1");
    await part(app, "views").selectOption("seat");
    for (const code of ["奥", "左", "床", "A"])
      await expect(chips(app, code)).toHaveCount(0);
    await expect(part(app, "pview-list").locator("li")).toHaveCount(0);
    if (await part(app, "fallback").isHidden()) {
      await expect.poll(() => lit(app)).toBeLessThan(0.01);
      await expect.poll(() => shown(app)).toBeLessThan(0.05);
    }

    // 同じ仕切りを消すと、3 つとも奥の壁に届く。
    await part(app, "tree").locator('button[data-code="A"]').first().click();
    await page.keyboard.press("Delete");
    await expect(chips(app, "奥")).toHaveCount(1);
    await expect(part(app, "pview-list")).toContainText("奥");
    if (await part(app, "fallback").isHidden()) {
      await expect.poll(() => lit(app)).toBeGreaterThan(0.2);
      await expect.poll(() => shown(app)).toBeGreaterThan(0.8);
    }
  });

  test("天井の高さに吊ったプロジェクタの光は、その天井に遮られない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, {
      ...exhibition,
      solids: [
        ...room,
        {
          code: "天井",
          name: "天井",
          kind: "plane",
          params: { w: 8, h: 6 },
          pos: [0, 3, 0],
          rot: [90, 0, 0],
          room: true,
        },
      ],
      // 採寸の丸めで、天井の面よりわずかに上に出た位置
      projectors: [{ ...projector, pos: [0, 3.001, 2.4] }],
    });
    await part(app, "modes").selectOption("1");
    await part(app, "views").selectOption("seat");
    await expect(chips(app, "奥")).toHaveCount(1);
    if (await part(app, "fallback").isHidden()) {
      await expect.poll(() => lit(app)).toBeGreaterThan(0.2);
      await expect.poll(() => shown(app)).toBeGreaterThan(0.8);
    }
  });
});

test.describe("基準点と、測った距離からの配置 (#1130)", () => {
  test("部屋のないステージで5点を登録し、2点からの距離で箱の角を実物の側に合わせる", async ({
    page,
  }) => {
    const app = await openEditor(page, true);
    const status = part(app, "status");
    const inspector = part(app, "inspector");
    const value = (key: string) => inspector.locator(`[data-k="${key}"]`);
    await addItem(app, "box");
    // 基準点が無いうちは、今までどおりステージの座標だけで編集する。
    await expect(value("px")).toHaveValue("0.20");
    await expect(value("base")).toHaveCount(0);
    await roomRow(app).click();
    await roomRow(app).press("Delete");
    const version = await saved(app);

    const places = [
      ["床のテープ", "0", "0", "0"],
      ["柱の角", "5", "0", "0"],
      ["壁の印", "1", "0", "-4"],
      ["扉の角", "6", "0", "3"],
      ["梁の印", "2", "2.75", "1.234"],
    ] as const;
    for (const [name, x, y, z] of places) {
      await addItem(app, "point");
      await changeValue(app, "name", name);
      for (const [key, n] of [
        ["px", x],
        ["py", y],
        ["pz", z],
      ] as const)
        await changeValue(app, key, n);
    }
    await expect(value("pz")).toHaveValue("1.234");
    await expect(pointRow(app, 5)).toContainText("梁の印");
    // 名前を空にはできない。
    await changeValue(app, "name", " ");
    await expect(value("name")).toHaveValue("梁の印");
    await expect(status).toContainText("名前を入力");
    await changeValue(app, "name", "梁の印 ");
    expect(await saved(app)).toBe(version);

    await app.locator('button[data-code="A"]').click();
    await openMeasure(app);
    await expect(value("spot")).toHaveValue("手前の左下");
    await distance(app, 1).fill("3");
    await expect(measured(app)).toContainText("あと2点から測ってください");
    await distance(app, 2).fill("4");
    await expect(measured(app)).toContainText("あと1点から測ってください");
    await value("level").fill("0");
    const choices = measured(app).locator('input[type="radio"]');
    await expect(choices).toHaveCount(2);
    await expect(measured(app).locator("fieldset label")).toContainText([
      /候補1点1 から 点2 の向きに 1\.80\sm、[左右]へ 2\.40\sm、床から 0\.00\sm/,
      /候補2点1 から 点2 の向きに 1\.80\sm、[左右]へ 2\.40\sm、床から 0\.00\sm/,
    ]);
    // 側を選んで押すまで、箱も版も動かない。
    const apply = app.locator("[data-measure-apply]");
    await expect(apply).toBeDisabled();
    await app.getByRole("radio", { name: /左へ/ }).check();
    await expect(app.getByRole("radio", { name: /左へ/ })).toBeFocused();
    await expect(value("px")).toHaveValue("0.20");
    expect(await saved(app)).toBe(version);
    await apply.click();
    // 0.6 m 角の箱の、手前の左下の角が (1.8, 0, -2.4) に来る。
    await expect(value("px")).toHaveValue("2.10");
    await expect(value("py")).toHaveValue("0.30");
    await expect(value("pz")).toHaveValue("-2.70");
    await expect(apply).toHaveText("この位置に置いてあります");
    expect(await saved(app)).toBeGreaterThan(version);

    const { scene } = await savedStage(page);
    expect(scene.points).toEqual(
      places.map(([name, ...pos], i) => ({
        code: "点" + (i + 1),
        name,
        pos: pos.map(Number),
      }))
    );
    expect(scene.solids[0].pos).toEqual([2.1, 0.3, -2.7]);
    await page.reload();
    await expect(pointRow(app, 1)).toContainText("床のテープ");
    await saved(app);
    const id = new URL(page.url()).pathname.split("/")[2];
    await page.goto("/stages/new?from=" + id);
    await expect(app).toHaveAttribute("data-ready", "true");
    await rename(app, "写し");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect(page.url()).not.toContain(id!);
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("基準の切り替えは表示だけを変え、基準点を動かしても消しても物と版は変わらない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, measuredHall);
    const inspector = part(app, "inspector");
    const value = (key: string) => inspector.locator(`[data-k="${key}"]`);
    const before = await savedStage(page);
    const previews = await part(app, "facecount").textContent();
    await app.locator('button[data-code="A"]').click();
    await expect(value("px")).toHaveValue("-0.75");
    await value("base").selectOption({ label: "点2 柱の角" });
    await expect(value("px")).toHaveValue("-5.75");
    await expect(value("pz")).toHaveValue("-3.75");
    expect(await saved(app)).toBe(1);
    // 基準は選択を変えても続く。入力した値は基準点からの値として読む。
    await app.locator('button[data-code="PJ1"]').click();
    await expect(value("px")).toHaveValue("-7.30");
    await changeValue(app, "px", "-7");
    expect(await saved(app)).toBeGreaterThan(1);
    await value("base").selectOption("");
    await expect(value("px")).toHaveValue("-2.00");
    await part(app, "reset-placement").click();
    const version = await saved(app);

    await pointRow(app, 2).click();
    await changeValue(app, "px", "9");
    expect(await saved(app)).toBe(version);
    await part(app, "reset-placement").click();
    await expect(value("px")).toHaveValue("5.00");
    expect(await saved(app)).toBe(version);
    await changeValue(app, "px", "9");
    await app.locator('button[data-code="A"]').click();
    await value("base").selectOption({ label: "点2 柱の角" });
    await expect(value("px")).toHaveValue("-9.75");
    await pointRow(app, 2).click();
    await pointRow(app, 2).press("Delete");
    await expect(pointRow(app, 2)).toHaveCount(0);
    // 基準にしていた点が消えたら、原点からの値に戻る。
    await app.locator('button[data-code="A"]').click();
    await expect(value("px")).toHaveValue("-0.75");
    // 消した点の識別子は、保存していない点でも使い回さない。
    await addItem(app, "point");
    await pointRow(app, 5).press("Delete");
    await expect(pointRow(app, 5)).toHaveCount(0);
    await addItem(app, "point");
    await expect(pointRow(app, 6)).toBeVisible();
    await expect(part(app, "facecount")).toHaveText(previews!);
    await saved(app);
    const after = await savedStage(page);
    expect(after.version).toBe(version);
    expect(after.scene.projectors).toEqual(before.scene.projectors);
    expect(after.scene.solids.map((s: { pos: number[] }) => s.pos)).toEqual(
      before.scene.solids.map((s: { pos: number[] }) => s.pos)
    );
    expect(after.scene.points.map((p: { code: string }) => p.code)).toEqual([
      "点1",
      "点3",
      "点4",
      "点6",
    ]);
  });

  test("4点から高さを使わずにプロジェクタを置き、決まらない距離では理由を示して動かさない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, measuredHall);
    const value = (key: string) =>
      part(app, "inspector").locator(`[data-k="${key}"]`);
    const apply = app.locator("[data-measure-apply]");
    await app.locator('button[data-code="PJ1"]').click();
    await openMeasure(app);
    await expect(value("spot")).toHaveCount(0);
    await expect(part(app, "measure")).toContainText("レンズの中心");
    const lens = [1.5, 2.2, 3.1];
    const far = (i: number) =>
      Math.hypot(...measuredHall.points![i]!.pos.map((n, k) => n - lens[k]!));
    const fill = async (n: number, d: number) =>
      distance(app, n).fill(d.toFixed(4));
    const unmoved = async () => {
      await expect(apply).toBeDisabled();
      await expect(value("px")).toHaveValue("-2.30");
      expect(await saved(app)).toBe(1);
    };

    // 床の3点だけでは床の上と下が残る。上を選んだ状態で両方を見せる。
    for (const n of [1, 2, 3]) await fill(n, far(n - 1));
    const choices = measured(app).locator('input[type="radio"]');
    await expect(choices).toHaveCount(2);
    await expect(measured(app).locator("label:has(:checked)")).toContainText(
      /床から 2\.20\sm$/
    );
    await expect(measured(app)).toContainText("当てはまる位置が2つ");
    await expect(measured(app)).toContainText("測り違いは見分けられません");
    await fill(4, far(3));
    await expect(choices).toHaveCount(1);
    await expect(measured(app)).toContainText("採寸とのずれ 点1 0 mm");

    // 1点を 3 cm 長く測ると、ずれが見える。
    await fill(3, far(2) + 0.03);
    await expect(measured(app)).toContainText("点3 −16 mm");
    await fill(3, far(2));
    await fill(2, far(1) + 1);
    await expect(choices).toHaveCount(0);
    await expect(measured(app)).toContainText("測り直してください");
    await unmoved();
    // ミリメートルで入れた値は受け取らない。
    await fill(2, 4500);
    await expect(measured(app)).toContainText("3,000 mm は 3");
    await expect(distance(app, 2)).toHaveAttribute("aria-invalid", "true");
    await unmoved();
    await fill(2, far(1));
    await apply.click();
    await expect(value("px")).toHaveValue("1.50");
    await expect(value("py")).toHaveValue("2.20");
    await expect(value("pz")).toHaveValue("3.10");
    expect(await saved(app)).toBeGreaterThan(1);
    await part(app, "reset-placement").click();

    // 選び直しても、入れた距離は残る。一直線の3点では決まらない。
    await pointRow(app, 3).click();
    await changeValue(app, "px", "2.5");
    await changeValue(app, "pz", "2");
    await app.locator('button[data-code="PJ1"]').click();
    await expect(distance(app, 1)).toHaveValue(far(0).toFixed(4));
    await distance(app, 4).fill("");
    await expect(measured(app)).toContainText("一直線に並んでいる");
    await expect(apply).toBeDisabled();
    await expect(value("px")).toHaveValue("-2.30");
  });

  test("模型の角や面を押して、基準点と測った場所を選べる", async ({ page }) => {
    const scene = structuredClone(measuredHall);
    scene.solids = [
      {
        code: "A",
        name: "箱",
        kind: "box",
        params: { w: 1, h: 1, d: 1 },
        pos: [2, 0.5, 1],
      },
    ];
    const app = await openEditor(page, false, scene);
    if (await part(app, "fallback").isVisible()) return;
    const value = (key: string) =>
      part(app, "inspector").locator(`[data-k="${key}"]`);
    const views = part(app, "views");
    const row = app.locator('button[data-code="A"]');
    await row.click();
    await part(app, "frame-selection").click();
    await views.selectOption("z");
    const box = (await part(app, "canvas").boundingBox())!;
    const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
    // 手前の面は、外接球を収めた距離より 0.5 m 近い。
    const slope = Math.tan((21 * Math.PI) / 180);
    const fit = Math.atan(slope * Math.min(1, box.width / box.height));
    const away = ((Math.sqrt(3) / 2) * 1.2) / Math.sin(fit) - 0.5;
    const half = ((0.5 / away / slope) * box.height) / 2;

    await pointRow(app, 4).click();
    const pick = app.locator("[data-pick-point]");
    await pick.click();
    await expect(pick).toHaveAttribute("aria-pressed", "true");
    await expect(part(app, "tool-hint")).toContainText("Esc でやめる");
    await page.keyboard.press("Escape");
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await expect(pointRow(app, 4)).toHaveAttribute("aria-pressed", "true");
    // 右上の角の少し内側を押すと、角に合う。
    await pick.click();
    await page.mouse.click(middle[0] + half - 5, middle[1] - half + 5);
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await expect(value("px")).toHaveValue("2.50");
    await expect(value("py")).toHaveValue("1.00");
    await expect(value("pz")).toHaveValue("1.50");
    expect(await saved(app)).toBe(1);

    await row.click();
    await openMeasure(app);
    await app.locator("[data-pick-spot]").click();
    await page.mouse.click(middle[0] + half / 2, middle[1]);
    await expect(value("spot")).toHaveValue("picked");
    // 面の途中の印から測り、その印が指定した所に来るように箱ごと動かす。
    const mark = [4, 0.5, -1];
    for (const n of [1, 2])
      await distance(app, n).fill(
        Math.hypot(
          ...scene.points![n - 1]!.pos.map((p, k) => p - mark[k]!)
        ).toFixed(4)
      );
    await value("level").fill("0.5");
    await app.getByRole("radio", { name: /左へ/ }).check();
    await app.locator("[data-measure-apply]").click();
    const near = async (key: string, want: number) =>
      expect(
        Math.abs(Number(await value(key).inputValue()) - want)
      ).toBeLessThan(0.02);
    await near("px", 3.75);
    await near("py", 0.5);
    await near("pz", -1.5);
  });
});

test.describe("採寸点に合わせた位置と向き (#1132)", () => {
  const panel = (app: Locator) => part(app, "align");
  const outcome = (app: Locator) => part(app, "align-result");
  const apply = (app: Locator) => app.locator("[data-align-apply]");
  const value = (app: Locator, key: string) =>
    part(app, "inspector").locator(`[data-k="${key}"]`);
  const mark = (app: Locator, n: number) =>
    panel(app).locator(`[data-mark="${n - 1}"]`);
  const axes = async (app: Locator, key: string, at: readonly number[]) => {
    for (const [axis, n] of at.entries())
      await panel(app)
        .locator(`[data-k="mark-${key}"][data-axis="${axis}"]`)
        .fill(String(n));
  };
  async function open(app: Locator, code: string) {
    await app.locator(`button[data-code="${code}"]`).click();
    await panel(app).getByText("採寸点から位置と向きを求める").click();
  }
  async function survey(
    app: Locator,
    n: number,
    spot: string,
    at: readonly number[]
  ) {
    await mark(app, n).click();
    await value(app, "mark-spot").selectOption(spot);
    await axes(app, "place", at);
  }
  /** 幅 1,000 mm の箱を、壁に平行に置いた展示室 */
  const hall: typeof exhibition = {
    ...measuredHall,
    solids: [
      ...exhibition.solids.filter((s) => s.room),
      {
        code: "A",
        name: "展示台",
        kind: "box",
        params: { w: 1, h: 0.9, d: 0.6 },
        pos: [-1, 0.45, -1],
      },
      {
        code: "B",
        name: "柱",
        kind: "box",
        params: { w: 0.4, h: 2.2, d: 0.4 },
        pos: [2.8, 1.1, -2],
      },
    ],
  };

  test("箱の奥の2角を測った位置に合わせ、適用してから保存・再編集しても同じ所にある", async ({
    page,
  }) => {
    const app = await openEditor(page, false, hall);
    const tree = part(app, "tree");
    const before = await savedStage(page);
    await open(app, "A");
    // 選ぶと面の行が開くので、当たり方はどれも選んだ後の一覧で比べる。
    await expect(tree).toContainText("A前");
    const lit = await tree.innerText();
    // 実測が入るまでは、必要な点の数だけ採寸点を並べて待つ。
    await expect(panel(app).locator("[data-mark]")).toHaveCount(2);
    await expect(mark(app, 1)).toContainText("実測なし");
    await survey(app, 1, "奥の左下", [1.2, 0, 0.8]);
    await expect(outcome(app)).toContainText("あと1点の実測が要ります");
    await expect(apply(app)).toBeDisabled();
    await survey(app, 2, "奥の右下", [2, 0, 1.4]);
    await expect(outcome(app)).toContainText(/向き Y\s−36\.87°/);
    await expect(outcome(app)).toContainText("ずれの RMS 0 mm");
    await expect(mark(app, 1)).toContainText("ずれ 0 mm");
    await expect(mark(app, 2)).toContainText("ずれ 0 mm");
    // 適用するまで、箱も版も動かない。閉じても同じ。
    await expect(value(app, "px")).toHaveValue("-1.00");
    await expect(value(app, "ry")).toHaveValue("0");
    expect(await saved(app)).toBe(1);
    await panel(app).getByText("採寸点から位置と向きを求める").click();
    await expect(apply(app)).toBeHidden();
    expect(await saved(app)).toBe(1);
    await panel(app).getByText("採寸点から位置と向きを求める").click();

    const count = await coverage(app);
    await apply(app).click();
    await expect(apply(app)).toHaveText("この配置に置いてあります");
    await expect(apply(app)).toBeDisabled();
    await expect(value(app, "ry")).toHaveValue("-36.87");
    await expect(value(app, "px")).toHaveValue("1.42");
    await expect(value(app, "py")).toHaveValue("0.45");
    await expect(value(app, "pz")).toHaveValue("1.34");
    expect(await saved(app)).toBeGreaterThan(1);
    await expect.poll(() => coverage(app)).toBeGreaterThan(count);
    const relit = await tree.innerText();
    expect(relit).not.toBe(lit);

    // 適用後も、保存時の配置に戻せる。
    await part(app, "reset-placement").click();
    await expect(value(app, "ry")).toHaveValue("0");
    await saved(app);
    expect((await savedStage(page)).scene).toMatchObject(before.scene);
    await expect(apply(app)).toHaveText("配置を適用");
    await apply(app).click();
    await saved(app);
    const after = await savedStage(page);
    const box = (stage: typeof after) =>
      stage.scene.solids.find((s: { code: string }) => s.code === "A");
    expect(box(after).pos).toEqual([1.42, 0.45, 1.34]);
    expect(box(after).rot).toEqual([0, expect.closeTo(-36.869898, 5), 0]);
    expect(box(after).params).toEqual(box(before).params);
    // 箱のほかは、何も動かない。部屋の寸法は、前の形を最初に保存したときに足される。
    Object.assign(box(after), { pos: null, rot: null });
    Object.assign(box(before), { pos: null, rot: null });
    expect(after.scene).toEqual({
      ...before.scene,
      rooms: after.scene.rooms,
    });

    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    await open(app, "A");
    await expect.poll(() => tree.innerText()).toBe(relit);
    await expect(value(app, "ry")).toHaveValue("-36.87");
    // 同じ所を測り直すと、もう置いてあると分かる。
    await survey(app, 1, "奥の左下", [1.2, 0, 0.8]);
    await survey(app, 2, "奥の右下", [2, 0, 1.4]);
    await expect(apply(app)).toHaveText("この配置に置いてあります");
    await saved(app);
  });

  test("向きが決まらない採寸点と模型に合わない実測では、理由を示して動かさない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, hall);
    const unmoved = async () => {
      await expect(apply(app)).toBeDisabled();
      await expect(value(app, "px")).toHaveValue("-1.00");
      await expect(value(app, "ry")).toHaveValue("0");
      expect(await saved(app)).toBe(1);
    };
    await open(app, "A");
    await survey(app, 1, "奥の左下", [1, 0, 1]);
    await survey(app, 2, "奥の左上", [1, 0.9, 1]);
    await expect(outcome(app)).toContainText("真上から見て重なっている");
    await unmoved();

    // 間隔を 10 cm 長く測った。
    await survey(app, 2, "奥の右下", [2.1, 0, 1]);
    await expect(outcome(app)).toContainText(/採寸点1と採寸点2/);
    await expect(outcome(app)).toContainText(
      /模型では 1\.00\sm、実測では 1\.10\sm/
    );
    await expect(mark(app, 2)).toContainText("ずれ 50 mm");
    await unmoved();
    // ミリメートルで入れた値は受け取らない。
    await axes(app, "place", [2000, 0, 1]);
    await expect(mark(app, 2)).toContainText("座標を確かめる");
    await expect(outcome(app)).toContainText("採寸点2に使えない値");
    await expect(
      panel(app).locator('[data-k="mark-place"][data-axis="0"]')
    ).toHaveAttribute("aria-invalid", "true");
    await unmoved();

    // 片側だけ高ければ、傾けずに合わせることはできない。
    await axes(app, "place", [1.8, 0.6, 1]);
    await expect(outcome(app)).toContainText("「自由に回す」を選び");
    await unmoved();
    await value(app, "turn").selectOption("free");
    await expect(panel(app).locator("[data-mark]")).toHaveCount(3);
    await expect(outcome(app)).toContainText("あと1点の実測が要ります");
    // 奥の左下から右へ 0.5 m の所は、ほかの 2 点と一直線に並ぶ。
    await survey(app, 3, "奥の左下", [1.4, 0.3, 1]);
    await axes(app, "shift", [0.5, 0, 0]);
    await expect(mark(app, 3)).toContainText("奥の左下の角＋ずれ");
    await expect(outcome(app)).toContainText("一直線に並んでいる");
    await unmoved();

    // 近い 2 点でも置けるが、端の誤差が大きいことを知らせる。
    await panel(app).getByRole("button", { name: "この採寸点を削除" }).click();
    await value(app, "turn").selectOption("level");
    await survey(app, 2, "奥の左下", [1.04, 0, 1]);
    await axes(app, "shift", [0.04, 0, 0]);
    await expect(outcome(app)).toContainText("離れた所を足すか");
    await expect(apply(app)).toBeEnabled();
    // 使えない値の採寸点があれば、残りの点だけで足りていても置かせない。
    await panel(app).getByRole("button", { name: "採寸点を足す" }).click();
    await axes(app, "place", [2000]);
    await expect(outcome(app)).toContainText("採寸点3に使えない値");
    await unmoved();
    await panel(app).getByRole("button", { name: "この採寸点を削除" }).click();
    // 1 点なら、向きを変えずに動かす。
    await panel(app).getByRole("button", { name: "この採寸点を削除" }).click();
    await value(app, "turn").selectOption("fixed");
    await expect(outcome(app)).toContainText("測り違いは見分けられません");
    await apply(app).click();
    await expect(value(app, "px")).toHaveValue("1.50");
    await expect(value(app, "pz")).toHaveValue("1.30");
    await expect(value(app, "ry")).toHaveValue("0");
  });

  test("実測の位置を基準点からの距離や座標で入れ、模型の点は辺や角に吸い付けて選ぶ", async ({
    page,
  }) => {
    const app = await openEditor(page, false, hall);
    await open(app, "A");
    const p = [1.2, 0, 0.8];
    // 点3 (1, 0, -2) からの座標で、奥の右下の角を入れる。
    await mark(app, 2).click();
    await value(app, "mark-spot").selectOption("奥の右下");
    await value(app, "mark-base").selectOption("点3");
    await axes(app, "place", [1, 0, 3.4]);
    await expect(mark(app, 2)).toContainText("実測あり");
    // 奥の左下の角は、床の2点からの距離で求める。側は選ぶまで決まらない。
    await mark(app, 1).click();
    await value(app, "mark-spot").selectOption("奥の左下");
    await value(app, "mark-way").selectOption("distance");
    for (const n of [1, 2]) {
      const from = hall.points![n - 1]!.pos;
      await panel(app)
        .locator(`[data-anchor="点${n}"]`)
        .fill(Math.hypot(...from.map((x, i) => x - p[i]!)).toFixed(4));
    }
    await panel(app).locator('[data-k="level"]').fill("0");
    await expect(mark(app, 1)).toContainText("候補を選ぶ");
    await expect(apply(app)).toBeDisabled();
    await panel(app).getByRole("radio", { name: /左へ/ }).check();
    await expect(outcome(app)).toContainText(/向き Y\s−36\.8/);
    await expect(apply(app)).toBeEnabled();
    // 別の採寸点を開いても、選んだ側は残る。
    await mark(app, 2).click();
    await mark(app, 1).click();
    await expect(panel(app).getByRole("radio", { name: /左へ/ })).toBeChecked();

    if (await part(app, "fallback").isVisible()) return;
    await part(app, "frame-selection").click();
    await part(app, "views").selectOption("z");
    const box = (await part(app, "canvas").boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // 手前の面 (幅 1 m・高さ 0.9 m) は、外接球を収めた距離より 0.3 m 近い。
    const slope = Math.tan((21 * Math.PI) / 180);
    const fit = Math.atan(slope * Math.min(1, box.width / box.height));
    const away = ((Math.hypot(1, 0.9, 0.6) / 2) * 1.2) / Math.sin(fit) - 0.3;
    const px = box.height / 2 / away / slope;
    const pick = app.locator("[data-pick-mark]");
    const chosen = value(app, "mark-spot").locator("option:checked");
    for (const [dx, dy, name] of [
      [0.5 * px - 5, -0.45 * px + 5, "模型で選んだ角"],
      [4, -0.45 * px + 5, "模型で選んだ辺の中点"],
      [0.25 * px, -0.45 * px + 4, "模型で選んだ辺の上"],
      [0.2 * px, 0.1 * px, "模型で選んだ面の上"],
    ] as const) {
      await pick.click();
      await expect(pick).toHaveAttribute("aria-pressed", "true");
      await page.mouse.click(x + dx, y + dy);
      await expect(chosen).toHaveText(name);
      await expect(pick).toHaveAttribute("aria-pressed", "false");
    }
    // 大きさを変えると、模型で選んだ所は指し直してもらう。
    await changeValue(app, "w", "1.2");
    await expect(mark(app, 1)).toContainText("模型の点を選ぶ");
    await expect(apply(app)).toBeDisabled();
  });

  test("GLB を3点から傾けて置き、保存後も傾きが残る。部屋には向きの欄を出さない", async ({
    page,
  }) => {
    const app = await openEditor(page, false, hall);
    await expect(roomRow(app)).toBeVisible();
    await roomRow(app).click();
    await expect(part(app, "measure")).toContainText("距離から位置を求める");
    await expect(panel(app)).toBeEmpty();
    await addButton(app).click();
    const chooser = page.waitForEvent("filechooser");
    await app.getByRole("button", { name: "GLB を読み込む" }).click();
    await (
      await chooser
    ).setFiles({
      name: "board.glb",
      mimeType: "model/gltf-binary",
      buffer: foldedPanel(),
    });
    await expect(app.locator("[data-join]")).toHaveCount(2);
    await panel(app).getByText("採寸点から位置と向きを求める").click();
    await value(app, "turn").selectOption("free");
    await expect(value(app, "rx")).toHaveCount(0);
    // 模型を X 軸で 30°、Z 軸で 90° 回し、(1, 1.5, 0.5) に置いた実物を測る。
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    const marks = [
      [
        [0, 0, 0],
        [1, 1.5, 0.5],
      ],
      [
        [1, 0, 0],
        [1, 1.5 + c, 0.5 + s],
      ],
      [
        [0, 1, 0],
        [0, 1.5, 0.5],
      ],
    ] as const;
    for (const [i, [local, at]] of marks.entries()) {
      await survey(app, i + 1, "origin", at);
      await axes(app, "shift", local);
    }
    await expect(outcome(app)).toContainText(
      /向き X\s30\.00°、Y\s[^、]*0\.00°、Z\s90\.00°/
    );
    await apply(app).click();
    await expect(value(app, "rx")).toHaveValue("30");
    await expect(value(app, "rz")).toHaveValue("90");
    await saved(app);
    const placed = (await savedStage(page)).scene.solids.at(-1);
    expect(placed.params).toEqual({ scale: 1 });
    [1, 1.5, 0.5].forEach((n, i) => expect(placed.pos[i]).toBeCloseTo(n, 5));
    [30, 0, 90].forEach((n, i) => expect(placed.rot[i]).toBeCloseTo(n, 4));
    await page.reload();
    await part(app, "tree")
      .getByRole("button", { name: /board.glb/ })
      .click();
    await expect(value(app, "rx")).toHaveValue("30");
    await expect(value(app, "rz")).toHaveValue("90");
    // 傾きは数値でも直せる。
    await changeValue(app, "rx", "0");
    // 光の計算が終わると欄が作り直され、打っている途中の値が消えることがある。傾きが無くなると欄も消える。
    await expect(async () => {
      const last = value(app, "rz");
      if ((await last.count()) > 0) {
        await last.fill("0", { timeout: 1000 });
        await page.keyboard.press("Tab");
      }
      await expect(value(app, "rx")).toHaveCount(0, { timeout: 1000 });
    }).toPass();
  });
});

test.describe("採寸から作る (#1364)", () => {
  const panel = (app: Locator) => part(app, "build");
  const outcome = (app: Locator) => part(app, "build-result");
  const create = (app: Locator) => app.locator("[data-build-create]");
  const value = (app: Locator, key: string) =>
    panel(app).locator(`[data-k="${key}"]`);
  const size = (app: Locator, name: string) =>
    panel(app).locator(`[data-length="${name}"]`);
  async function corner(app: Locator, n: number, at: number[]) {
    await panel(app)
      .locator(`[data-corner="${n - 1}"]`)
      .click();
    await value(app, "mark-way").selectOption("place");
    for (const [i, x] of at.entries())
      await panel(app)
        .locator(`[data-k="mark-place"][data-axis="${i}"]`)
        .fill(String(x));
  }
  const objects = (app: Locator) =>
    part(app, "tree").locator("button[data-code]");

  test("5点から続きの壁を作り、共有する角を直してから確定し、保存と複製の後も同じ所に立つ", async ({
    page,
  }) => {
    // 角を 1 つずつ入れるので、手元で 16 秒、混んだ runner では 30 秒を越えうる。
    test.slow();
    const app = await openEditor(page, false, measuredHall);
    const before = await objects(app).count();
    await addItem(app, "build");
    await expect(value(app, "build-form")).toBeFocused();
    await expect(create(app)).toBeDisabled();
    // 置いてある基準点を、順に最初の角にする。
    await expect(value(app, "mark-base")).toHaveValue("点1");
    await expect(outcome(app)).toContainText("高さを入れてください");
    const corners = [
      [0, 0, 0],
      [2, 0, -1],
      [4, 0, -1],
      [5, 0, 1],
      [7, 0, 1],
    ];
    for (const [i, at] of corners.entries()) {
      if (i > 1) await panel(app).locator("[data-corner-add]").click();
      await corner(app, i + 1, at);
    }
    await size(app, "height").fill("2.5");
    await expect(create(app)).toHaveText("壁を4枚作る");
    // 交わる位置に直すと、直す角を示して作れない。
    await corner(app, 4, [1, 0, -3]);
    await corner(app, 5, [1, 0, 3]);
    await expect(outcome(app)).toContainText(
      "点1から始まる壁と点4から始まる壁が交わっています"
    );
    await expect(create(app)).toBeDisabled();
    await corner(app, 4, [5, 0, 1.5]);
    await corner(app, 5, [7, 0, 1.5]);
    await expect(outcome(app)).toContainText("2.69");
    // 確定するまで、立体も版も変わらない。
    await expect(objects(app)).toHaveCount(before);
    expect(await saved(app)).toBe(1);
    // 別の物を選んで閉じても、入れた値は残る。
    await pointRow(app, 1).click();
    await expect(panel(app)).toBeEmpty();
    await addItem(app, "build");
    await expect(size(app, "height")).toHaveValue("2.5");
    await create(app).click();
    await expect(objects(app)).toHaveCount(before + 4);
    await expect(part(app, "selection-title")).toContainText("壁");
    expect(await saved(app)).toBeGreaterThan(1);

    const { scene } = await savedStage(page);
    const walls = scene.solids.slice(-4) as {
      params: { w: number; h: number };
      pos: number[];
      rot: number[];
    }[];
    // 隣り合う壁の端が、共有する角で重なる。
    const end = (i: number, k: number) => {
      const { params, pos, rot } = walls[i]!;
      const turn = (rot[1]! * Math.PI) / 180;
      return [
        pos[0]! + (k * params.w * Math.cos(turn)) / 2,
        pos[2]! - (k * params.w * Math.sin(turn)) / 2,
      ];
    };
    [corners[0], corners[1], corners[2], [5, 0, 1.5], [7, 0, 1.5]].forEach(
      (at, i) => {
        for (const [x, z] of [
          ...(i < 4 ? [end(i, -1)] : []),
          ...(i > 0 ? [end(i - 1, 1)] : []),
        ] as [number, number][]) {
          expect(x).toBeCloseTo(at![0]!, 4);
          expect(z).toBeCloseTo(at![2]!, 4);
        }
      }
    );
    await page.reload();
    await expect(objects(app)).toHaveCount(before + 4);
    const id = new URL(page.url()).pathname.split("/")[2];
    await page.goto("/stages/new?from=" + id);
    await expect(app).toHaveAttribute("data-ready", "true");
    await rename(app, "写し");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("箱の隣の角を測ると直角からのずれを示し、やめると何も残らない", async ({
    page,
  }) => {
    const app = await openEditor(page);
    const before = await objects(app).count();
    await addItem(app, "build");
    await value(app, "build-form").selectOption("box");
    await corner(app, 1, [1.2, 0, 0.8]);
    await corner(app, 2, [2, 0, 1.4]);
    await size(app, "height").fill("0.9");
    await expect(outcome(app)).toContainText("奥行きを入れるか");
    await size(app, "depth").fill("500000");
    await expect(outcome(app)).toContainText("1000 m までで");
    await expect(create(app)).toBeDisabled();
    await size(app, "depth").fill("0.5");
    await expect(create(app)).toBeEnabled();
    await panel(app).locator("[data-corner-add]").click();
    await expect(size(app, "depth")).toHaveCount(0);
    await expect(outcome(app)).toContainText("点3の位置を入れるか");
    await corner(app, 3, [1.708, 0, 1.806]);
    await expect(outcome(app)).toContainText("点3が 10 mm ずれます");
    await expect(outcome(app)).toContainText("1.00、0.50、0.90 m");
    await app.locator("[data-build-cancel]").click();
    await expect(panel(app)).toBeEmpty();
    await expect(objects(app)).toHaveCount(before);
    expect(await saved(app)).toBe(1);

    // やめた後は空から始まる。
    await addItem(app, "build");
    await expect(value(app, "build-form")).toHaveValue("wall");
    await value(app, "build-form").selectOption("box");
    await corner(app, 1, [1.2, 0, 0.8]);
    await corner(app, 2, [2, 0, 1.4]);
    await size(app, "height").fill("0.9");
    await size(app, "depth").fill("0.5");
    await panel(app).getByLabel("置く側を逆にする").check();
    await create(app).click();
    const settings = part(app, "settings");
    for (const [key, n] of [
      ["w", "1.00"],
      ["h", "0.90"],
      ["d", "0.50"],
      ["px", "1.45"],
      ["pz", "1.30"],
    ] as const)
      await expect(settings.locator(`[data-k="${key}"]`)).toHaveValue(n);
  });

  test("3つの角から傾いた板を作り、当たり方を面として確かめられる", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await addItem(app, "build");
    await value(app, "build-form").selectOption("plate");
    await corner(app, 1, [-1, 1, 0]);
    await corner(app, 2, [1, 1, 0]);
    await corner(app, 3, [3, 1, 0]);
    await expect(outcome(app)).toContainText("一直線に並んでいる");
    await corner(app, 3, [1, 1.6, -0.8]);
    await create(app).click();
    const settings = part(app, "settings");
    await expect(settings.locator('[data-k="w"]')).toHaveValue("2.00");
    await expect(settings.locator('[data-k="h"]')).toHaveValue("1.00");
    await expect(settings.locator('[data-k="rx"]')).toHaveValue("-53.13");
    await expect(settings).toContainText("面 1 のうち 1 に光が届きます");
  });

  test("L字の台と床の面を輪郭から作り、面ごとの光を確かめて、保存と複製の後も形が残る", async ({
    page,
  }) => {
    // 角を 1 つずつ入れるので、手元で 13 秒、混んだ runner では 30 秒を越える。
    test.slow();
    const app = await openEditor(page);
    const settings = part(app, "settings");
    const ring = [
      [-1, 0, 1.5],
      [1, 0, 1.5],
      [1, 0, 1],
      [-0.5, 0, 1],
      [-0.5, 0, 0],
      [-1, 0, 0],
    ];
    const enter = async (form: string, corners: number[][]) => {
      await addItem(app, "build");
      await value(app, "build-form").selectOption(form);
      for (const [i, at] of corners.entries()) {
        if (i > 2) await panel(app).locator("[data-corner-add]").click();
        await corner(app, i + 1, at);
      }
    };
    await enter("column", ring.with(1, [-0.8, 0, -0.5]));
    await expect(outcome(app)).toContainText("始まる辺が交わっています");
    await expect(create(app)).toBeDisabled();
    await corner(app, 2, ring[1]!);
    await expect(outcome(app)).toContainText("高さを入れてください");
    await size(app, "height").fill("0.6");
    await create(app).click();
    await expect(part(app, "selection-title")).toContainText("台");
    await expect(settings).toContainText("面 7 のうち");
    await expect(settings.locator('[data-k="h"]')).toHaveValue("0.60");
    await settings.locator('[data-k="h"]').fill("0.5");
    await settings.locator('[data-k="h"]').press("Tab");
    // 測る場所には、輪郭の角を番号で出す。
    await addItem(app, "point");
    await app.locator('button[data-code="G"]').click();
    await openMeasure(app);
    await expect(
      part(app, "measure").locator('[data-k="spot"] option')
    ).toHaveCount(13);

    await enter("outline", [
      [1, 1.7, 0.4],
      [1.8, 1.7, 0.4],
      [1.8, 1.7, -0.2],
      [1.4, 1.7, -0.5],
      [1, 1.7, -0.2],
    ]);
    await create(app).click();
    await expect(settings).toContainText("面 1 のうち 1 に光が届きます");
    await saved(app);
    const { scene } = await savedStage(page);
    expect(
      scene.solids
        .slice(-2)
        .map((s: { kind: string; params: object; outline: unknown[] }) => [
          s.kind,
          s.params,
          s.outline.length,
        ])
    ).toEqual([
      ["column", { h: 0.5 }, 6],
      ["outline", {}, 5],
    ]);
    const id = new URL(page.url()).pathname.split("/")[2];
    await page.goto("/stages/" + id);
    await expect(page.locator("[data-stage-diagram]").first()).toHaveAttribute(
      "data-ready",
      "true"
    );
    await page.goto("/stages/new?from=" + id);
    await expect(app).toHaveAttribute("data-ready", "true");
    await rename(app, "写し");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect((await savedStage(page)).scene).toEqual(scene);
  });
});

test("別の画面の変更は上書きせず、読み直すか複製するかを選べ、Cast には保存した物を渡す", async ({
  page,
}) => {
  const app = await openEditor(page, true);
  const name = app.locator('[data-control="name"]');
  await rename(app, "光の展示室");
  await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
  await saved(app);
  const data = await savedStage(page);
  const id: string = data.id;
  expect(data.visibility).toBe("unlisted");
  const elsewhere = async (text: string) => {
    const prior = await savedStage(page);
    const response = await page.request.put("/api/stages/" + prior.id, {
      headers,
      data: { ...prior, name: text },
    });
    expect(response.ok()).toBe(true);
  };
  await elsewhere("別の画面の展示室");
  await rename(app, "途中の名前");
  await expect(saveState(app)).toContainText("別の画面で変更されました");
  // 打った欄から直接押しても効く。
  await name.fill("書きかけ");
  await saveState(app).getByRole("button", { name: "複製する" }).click();
  await expect(page).not.toHaveURL(new RegExp(id));
  await saved(app);
  const copy = await savedStage(page);
  expect(copy).toMatchObject({ name: "書きかけ", visibility: "unlisted" });
  await expect(part(app, "size-back")).toHaveAttribute(
    "href",
    "/stages/" + copy.id
  );
  const original = await page.request.get("/api/stages/" + id);
  expect((await original.json()).name).toBe("別の画面の展示室");

  // 読み直すと、別の画面で変えた方になる。
  await elsewhere("もう一つの画面");
  await rename(app, "捨てる名前");
  await saveState(app).getByRole("button", { name: "読み直す" }).click();
  await expect(name).toHaveValue("もう一つの画面");
  await expect(app).toHaveAttribute("data-ready", "true");

  // 自動の保存を待たずに押しても、最後の変更まで渡す。
  await name.fill("書きかけ");
  await app.getByRole("button", { name: "Cast で開く" }).click();
  await expect(page.locator("#cast-stage")).toContainText("書きかけ");
  expect(new URL(page.url()).searchParams.get("stage")).toBe(copy.id);
});
test("触っていない新しいステージも、Cast で開くと作られる", async ({
  page,
}) => {
  const app = await openEditor(page, true);
  await app.getByRole("button", { name: "Cast で開く" }).click();
  await expect(page.locator("#cast-stage")).toContainText("新しいステージ");
  expect(new URL(page.url()).searchParams.get("stage")).toBeTruthy();
});
test("ログイン前と別の利用者は更新できず、複製は独立する", async ({ page }) => {
  await openEditor(page);
  const edit = page.url();
  const id = new URL(edit).pathname.split("/")[2];
  await page.context().clearCookies();
  await page.goto(edit);
  await expect(page.locator('[data-part="app"]')).toHaveCount(0);
  await page.goto("/edit");
  await loginAsSecondViewer(page);
  const response = await page.goto(edit);
  expect(response?.status()).toBe(403);
  const data = await (await page.request.get("/api/stages/" + id)).json();
  expect(
    (await page.request.put("/api/stages/" + id, { headers, data })).status()
  ).toBe(403);
  await page.goto("/stages/new?from=" + id);
  const app = page.locator('[data-part="app"]');
  await expect(app).toHaveAttribute("data-ready", "true");
  await rename(app, "写し");
  await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
  expect(page.url()).not.toBe(edit);
});

// 1枚の四角と、辺を共有する別の向きの三角形。
function foldedPanel() {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1,
  ]);
  const length = positions.byteLength;
  const json = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: length }],
    bufferViews: [{ buffer: 0, byteLength: length }],
    accessors: [
      {
        bufferView: 0,
        count: 9,
        componentType: 5126,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 1],
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
  const n = Math.ceil(json.length / 4) * 4;
  const bytes = Buffer.alloc(28 + n + length, 32);
  [0x46546c67, 2, bytes.length, n, 0x4e4f534a].forEach((v, i) =>
    bytes.writeUInt32LE(v, 4 * i)
  );
  bytes.write(json, 20);
  bytes.writeUInt32LE(length, 20 + n);
  bytes.writeUInt32LE(0x004e4942, 24 + n);
  Buffer.from(positions.buffer).copy(bytes, 28 + n);
  return bytes;
}
test("GLB の面をまとめて保存し、再読込後に元の面へ戻せる", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.text().includes("Shader Error")) errors.push(msg.text());
  });
  const app = await openEditor(page, true);
  const file = app.locator("[data-model]");
  const name = "board.glb",
    mimeType = "model/gltf-binary";
  await file.setInputFiles({ name, mimeType, buffer: Buffer.from("x") });
  await expect(part(app, "status")).toContainText("GLB");
  await addButton(app).click();
  const chooser = page.waitForEvent("filechooser");
  await app.getByRole("button", { name: "GLB を読み込む" }).click();
  await (await chooser).setFiles({ name, mimeType, buffer: foldedPanel() });
  const checkboxes = app.locator("[data-join]");
  await expect(checkboxes).toHaveCount(2);
  await checkboxes.first().check();
  await checkboxes.last().check();
  await app.locator("[data-combine]").click();
  await expect(checkboxes).toHaveCount(1);
  await saved(app);
  await page.getByRole("link", { name: "ステージの詳細" }).click();
  await expect(page.locator("[data-face-count]")).toHaveText(/投影面 \d+ 面/);
  await expect(page.locator("[data-stage-diagram]")).toHaveAttribute(
    "data-turnable",
    ""
  );
  await page.setViewportSize({ width: 768, height: 1024 });
  const models: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/stages\/[^/]+\/[a-f0-9]{64}$/.test(request.url()))
      models.push(request.url());
  });
  await page.getByRole("link", { name: "編集する" }).click();
  await expect(part(app, "size-guide")).toBeVisible();
  expect(models).toHaveLength(0);
  await page.setViewportSize({ width: 1024, height: 768 });
  await part(app, "tree")
    .getByRole("button", { name: /board.glb/ })
    .click();
  expect(models).toHaveLength(1);
  await expect(checkboxes).toHaveCount(1);
  await app.locator("[data-split]").click();
  await expect(checkboxes).toHaveCount(2);
  expect(errors).toEqual([]);
});
test("16台目の解像度を変更し、削除と追加をしても選択が重ならない", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.text().includes("Shader Error")) errors.push(msg.text());
  });
  // 上限の直前から、実際の追加・拒否・途中の削除・再追加を操作する。
  const app = await openEditor(page, false, {
    ...exhibition,
    solids: exhibition.solids.slice(0, 3),
    projectors: Array.from({ length: 15 }, (_, i) => ({
      ...exhibition.projectors[0]!,
      pos: [i / 4, 2, 2],
    })),
  });
  const list = part(app, "tree").locator("button[data-projector]");
  await expect(list).toHaveCount(15);
  await addItem(app, "projector");
  await expect(list).toHaveCount(16);
  await expect(app.locator('[data-pv="15"]')).toBeInViewport({ ratio: 0.99 });
  await addItem(app, "projector");
  await expect(part(app, "status")).toContainText("16 台");
  await list.nth(3).press("Delete");
  await expect(list).toHaveCount(15);
  await addItem(app, "projector");
  await expect(
    part(app, "tree").locator('button[data-code="PJ16"]')
  ).toHaveCount(1);
  const width = part(app, "inspector").locator('[data-k="width"]');
  await part(app, "inspector")
    .locator("summary")
    .filter({ hasText: "解像度" })
    .click();
  await width.fill("8192");
  await width.press("Tab");
  await saved(app);
  await page.reload();
  await list.last().click();
  await part(app, "inspector")
    .locator("summary")
    .filter({ hasText: "解像度" })
    .click();
  await expect(width).toHaveValue("8192");
  expect(errors).toEqual([]);
});
test("模型が静止している間は WebGL の描画を止め、視点を変えたら再描画する", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.clear;
    WebGL2RenderingContext.prototype.clear = function (mask) {
      const canvas = this.canvas;
      if (
        canvas instanceof HTMLCanvasElement &&
        canvas.closest('[data-part="viewport"]')
      ) {
        canvas.dataset.clears = String(Number(canvas.dataset.clears ?? 0) + 1);
      }
      original.call(this, mask);
    };
  });
  const app = await openEditor(page, true);
  if (await part(app, "fallback").isVisible()) return;
  const canvas = part(app, "viewport").locator("canvas");
  await expect(canvas).toHaveAttribute("data-clears", /^[1-9]/);
  const idle = await canvas.evaluate(async (el) => {
    const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await next();
    await next();
    const before = el.getAttribute("data-clears");
    await next();
    await next();
    await next();
    return before === el.getAttribute("data-clears");
  });
  expect(idle).toBe(true);
  const before = await canvas.getAttribute("data-clears");
  await part(app, "views").selectOption("top");
  await expect(canvas).not.toHaveAttribute("data-clears", before!);
});

const production = {
  "X-Test-Environment": "production",
  "X-Test-Editing": "beta",
  "X-Test-Others": "production",
};
test("先行公開の制作を環境ごとに判定し、本番の作者には閲覧と退避を残す", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const data = {
    name: "制限の確認",
    visibility: "unlisted",
    scene: exhibition,
  };
  for (const [environment, editing, allowed] of [
    ["dev", "beta", true],
    ["beta", "beta", true],
    ["beta", "dev", false],
    ["production", "beta", false],
    ["production", "production", true],
  ] as const) {
    const policy = {
      "X-Test-Environment": environment,
      "X-Test-Editing": editing,
      "X-Test-Others": "production",
    };
    await page.setExtraHTTPHeaders(policy);
    const response = await page.goto("/stages");
    expect(response?.headers()["cache-control"]).toContain("no-store");
    await expect(page.locator('a[href="/stages/new"]')).toHaveCount(
      allowed ? 1 : 0
    );
    expect((await page.goto("/stages/new"))?.status()).toBe(
      allowed ? 200 : 403
    );
    const res = await page.request.post("/api/stages", {
      headers: { ...headers, ...policy },
      data,
    });
    expect(res.status()).toBe(allowed ? 201 : 403);
  }
  const created = await page.request.post("/api/stages", { headers, data });
  const { id } = await created.json();
  await page.setExtraHTTPHeaders(production);
  await page.goto("/stages/" + id);
  await expect(page.getByRole("heading", { name: data.name })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /編集する|複製する/ })
  ).toHaveCount(0);
  await expect(page.getByText("模型の設定（JSON）")).toBeVisible();
  for (const path of ["/stages/" + id + "/edit", "/stages/new?from=" + id]) {
    expect((await page.goto(path))?.status()).toBe(403);
    await expect(page.locator("[data-stage-editor]")).toHaveCount(0);
  }
  const dev = { "X-Test-Environment": "dev", "X-Test-Removed": "1" };
  await page.setExtraHTTPHeaders(dev);
  const home = await page.goto("/");
  expect(home?.headers()["cache-control"]).toContain("private");
  await expect(page.locator('a[href="/stages"],[data-stage]')).toHaveCount(0);
  expect((await page.goto("/stages/" + id))?.status()).toBe(200);
  await expect(
    page.getByRole("link", { name: /Cast|複製する|編集する/ })
  ).toHaveCount(0);
  await page.context().clearCookies();
  expect((await page.goto("/stages/" + id))?.status()).toBe(404);
  await page.setExtraHTTPHeaders(production);
  expect((await page.goto("/stages/" + id))?.status()).toBe(200);
  await expect(page.getByRole("button", { name: "ダウンロード" })).toHaveCount(
    0
  );
});

test("GLB 登録を拒否されたら書きかけと素材を同じ画面から退避できる", async ({
  page,
}) => {
  const app = await openEditor(page, true);
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "GET" && req.url().includes("/api/stages"))
      requests.push(req.url());
  });
  const bytes = foldedPanel();
  await page.setExtraHTTPHeaders(production);
  await app.locator("[data-model]").setInputFiles({
    name: "board.glb",
    mimeType: "model/gltf-binary",
    buffer: bytes,
  });
  await expect(app.locator("[data-join]")).toHaveCount(2);
  await expect(saveState(app)).toContainText("この環境");
  const name = app.locator('[data-control="name"]');
  await name.fill("保存前の展示");
  await app.getByRole("button", { name: "ダウンロード" }).click();
  const download = async (label: RegExp) => {
    const event = page.waitForEvent("download");
    await page.getByRole("link", { name: label }).click();
    return (await event).path();
  };
  const { readFile } = await import("node:fs/promises");
  const input = JSON.parse(await readFile(await download(/JSON/), "utf8"));
  expect(input.name).toBe("保存前の展示");
  expect(input.scene.solids.at(-1).kind).toBe("glb");
  expect(await readFile(await download(/GLB/))).toEqual(bytes);
  // 模型を受け取らない環境では、ステージも作らない。
  expect([...new Set(requests)]).toEqual([WEB_ORIGIN + "/api/stages/models"]);
});

test("Dev の指定解除後は保存を拒み、自作の JSON と参照中の GLB だけを退避できる", async ({
  page,
}) => {
  const app = await openEditor(page, true);
  const dev = { "X-Test-Environment": "dev" };
  await page.setExtraHTTPHeaders(dev);
  const bytes = foldedPanel();
  await app.locator("[data-model]").setInputFiles({
    name: "board.glb",
    mimeType: "model/gltf-binary",
    buffer: bytes,
  });
  await expect(app.locator("[data-join]")).toHaveCount(2);
  await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
  await saved(app);
  const path = new URL(page.url()).pathname.replace(/\/edit$/, "");
  const removed = { ...dev, "X-Test-Removed": "1" };
  await page.setExtraHTTPHeaders(removed);
  const result = page.waitForResponse(
    (r) =>
      r.url() === WEB_ORIGIN + "/api" + path && r.request().method() === "PUT"
  );
  await rename(app, "未保存");
  expect((await result).status()).toBe(403);
  await expect(app.locator('[data-control="export"]')).toBeVisible();
  await expect(app.locator('[data-control="cast"]')).toBeHidden();
  await expect(app.locator('[data-control="name"]')).toHaveValue("未保存");
  const detail = await page.context().newPage();
  await detail.setExtraHTTPHeaders(removed);
  await detail.goto(path);
  await expect(detail.locator("[data-stage-diagram]")).toHaveAttribute(
    "data-ready",
    "true"
  );
  const model = await detail
    .getByRole("link", { name: /GLB/ })
    .getAttribute("href");
  expect(model).toMatch(/^\/api\/stages\/[a-f0-9-]+\/[a-f0-9]{64}\?download$/);
  const request = (url: string, origin = WEB_ORIGIN) =>
    page.request.get(url, { headers: { ...removed, Origin: origin } });
  const json = await request("/api" + path + "?download");
  const stored = await json.json();
  expect(stored.name).not.toBe("未保存");
  expect(model).toBe(
    "/api" + path + "/" + stored.scene.solids.at(-1).hash + "?download"
  );
  const glb = await request(model!);
  for (const response of [json, glb]) {
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(response.headers()["content-disposition"]).toContain("attachment");
    expect(new URL(response.url()).origin).toBe(WEB_ORIGIN);
  }
  expect(await glb.body()).toEqual(bytes);
  expect((await request("/api" + path + "/" + "0".repeat(64))).status()).toBe(
    404
  );
  expect((await request("/api" + path, CAST_ORIGIN)).status()).toBe(404);
  await page.context().clearCookies();
  expect((await request(model!)).status()).toBe(404);
});

test.describe("会場で合わせる (#1122)", () => {
  const panel = (app: Locator) => part(app, "calibrate");
  const outcome = (app: Locator) => part(app, "calibrate-result");
  const apply = (app: Locator) => panel(app).locator("[data-calibrate-apply]");
  const value = (app: Locator, key: string) =>
    panel(app).locator(`[data-k="${key}"]`);
  const row = (app: Locator, n: number) =>
    panel(app).locator(`[data-match="${n - 1}"]`);
  /** 実物の側のプロジェクタ。模型の設定 (1台目) とは少し違う。 */
  const real: Optics = {
    pos: [-2.1, 2.7, 2.45],
    rot: [-0.4, -0.38, 0.02],
    throwRatio: 1.25,
    shiftV: 0.05,
    width: 1920,
    height: 1080,
  };
  // 奥の壁・床・箱の角。奥行きが散らばる。
  const corners: Vec3[] = [
    [-1.8, 1.4, -3],
    [1.5, 1.6, -3],
    [1.5, 0.2, -3],
    [-0.15, 1.2, -1.15],
    [-1.35, 1.2, -1.15],
    [-0.15, 0, -1.15],
    [1, 0, -1.4],
  ];
  function hit(at: Vec3) {
    const px = project(real, at)!.map(Math.round) as Pixel;
    // 画面の外は合わせられない。
    expect(px[0]).toBeGreaterThan(0);
    expect(px[0]).toBeLessThan(real.width);
    expect(px[1]).toBeGreaterThan(0);
    expect(px[1]).toBeLessThan(real.height);
    return px;
  }

  async function start(page: Page) {
    const app = await openEditor(page);
    await part(app, "tree").locator("button[data-projector]").first().click();
    await panel(app).locator("summary").first().click();
    return app;
  }
  async function place(app: Locator, at: Vec3) {
    await value(app, "mark-way").selectOption("place");
    for (const [i, x] of at.entries())
      await panel(app)
        .locator(`[data-k="mark-place"][data-axis="${i}"]`)
        .fill(String(x));
  }
  async function aim(app: Locator, px: Pixel) {
    for (const [i, x] of px.entries())
      await panel(app)
        .locator(`[data-k="match-px"][data-axis="${i}"]`)
        .fill(String(x));
  }
  async function match(app: Locator, list: [Vec3, Pixel][]) {
    for (const [i, [at, px]] of list.entries()) {
      if (i) await panel(app).locator("[data-match-add]").click();
      await place(app, at);
      await aim(app, px);
      await panel(app).locator("[data-match-set]").click();
    }
  }

  test("7点から設定を求め、採用して保存すると、プロジェクタだけが変わる", async ({
    page,
  }) => {
    const app = await start(page);
    const before = await savedStage(page);
    await expect(outcome(app)).toContainText("あと6点");
    await match(
      app,
      corners.map((at) => [at, hit(at)])
    );
    await expect(outcome(app)).toContainText("ずれの RMS");
    await expect(row(app, 7)).toContainText("ずれ");
    // 採用するまで、ステージは変わらない。
    expect(await saved(app)).toBe(1);
    await apply(app).click();
    expect(await saved(app)).toBeGreaterThan(1);
    await expect(apply(app)).toHaveText("この設定にしてあります");
    // 戻すと元の設定になり、もう一度採用できる。
    await panel(app).locator("[data-calibrate-undo]").click();
    await expect(apply(app)).toBeEnabled();
    await apply(app).click();
    await saved(app);
    const { scene } = await savedStage(page);
    expect(scene.solids).toEqual(before.scene.solids);
    expect(scene.projectors.slice(1)).toEqual(before.scene.projectors.slice(1));
    const [p] = scene.projectors;
    const found: Optics = {
      ...real,
      pos: p.pos,
      rot: p.rot.map((n: number) => (n * Math.PI) / 180),
      throwRatio: p.throwRatio,
      shiftV: p.shiftV,
    };
    // 合わせるのに使っていない所でも、同じ画素に映る。
    for (const at of [
      [0, 1.2, -3],
      [-1, 0.4, -3],
      [0.3, 0.8, -1.6],
    ] as Vec3[]) {
      const [a, b] = [project(found, at)!, project(real, at)!];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(4);
    }
    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("実際の会場から、何も無い所で始めて、測った壁と箱にプロジェクタを合わせて保存できる (#1144)", async ({
    page,
  }) => {
    test.slow();
    await page.goto("/edit");
    await login(page);
    await page.goto("/stages");
    await page.getByRole("link", { name: "実際の会場から作る" }).click();
    await page.locator('[data-kind="projector"] [data-by="1"]').click();
    await page.locator('[data-targets] [value="solid"]').check();
    await page.locator("[data-next]").click();
    await page.locator('[data-go="shapes"]').click();
    const app = page.locator('[data-part="app"]');
    await expect(app).toHaveAttribute("data-ready", "true");
    const guide = part(app, "guide");
    const step = (name: string) => guide.locator(`[data-step="${name}"]`);
    const now = guide.locator('[aria-current="step"]');
    // 答えた台数のプロジェクタだけがあり、仮の部屋は無い。
    await expect(part(app, "room-count")).toHaveText("0");
    await expect(part(app, "solid-count")).toHaveText("0");
    await expect(part(app, "projector-count")).toHaveText("1 台");
    await expect(step("match")).toBeDisabled();
    await rename(app, "会場");
    await expect(saveState(app)).toContainText("映す面がありません");

    await part(app, "projectors").locator("button[data-projector]").click();
    await expect(part(app, "settings")).toContainText("今の位置は仮のものです");
    await expect(now).toContainText("基準点を足す");
    for (const x of [-1.8, 1.5]) {
      await step("points").click();
      await changeValue(app, "px", String(x));
      await changeValue(app, "pz", "-3");
    }
    // 基準点を、そのまま壁の角に使う。
    await expect(now).toContainText("採寸から作る");
    await now.click();
    await part(app, "build").locator('[data-length="height"]').fill("1.4");
    await app.locator("[data-build-create]").click();
    await addItem(app, "box");
    for (const [key, value] of [
      ["w", "1.2"],
      ["h", "1.2"],
      ["px", "-0.75"],
      ["py", "0.6"],
      ["pz", "-1.45"],
    ] as const)
      await changeValue(app, key, value);

    await expect(now).toContainText("プロジェクタを合わせる");
    await expect(step("match")).toContainText("0/1");
    await expect(step("check")).toBeDisabled();
    await now.click();
    // 角にした基準点を、座標を入れ直さずに順に合わせる。
    const floor: Vec3[] = [
      [-1.8, 0, -3],
      [1.5, 0, -3],
    ];
    for (const [i, at] of floor.entries()) {
      if (i) await panel(app).locator("[data-match-add]").click();
      await expect(value(app, "mark-base")).toHaveValue("点" + (i + 1));
      await aim(app, hit(at));
      await panel(app).locator("[data-match-set]").click();
    }
    for (const at of [
      [-1.8, 1.4, -3],
      [1.5, 1.4, -3],
      [-0.15, 1.2, -1.15],
      [-1.35, 1.2, -1.15],
      [-0.15, 0, -1.15],
    ] as Vec3[]) {
      await panel(app).locator("[data-match-add]").click();
      await place(app, at);
      await aim(app, hit(at));
      await panel(app).locator("[data-match-set]").click();
    }
    await expect(outcome(app)).toContainText("ずれの RMS");
    // 基準点を測り直しても、ほかの入力は残り、確かめる点が分かる。
    await pointRow(app, 1).click();
    await changeValue(app, "px", "-1.79");
    await step("match").click();
    await expect(row(app, 1)).toContainText("模型が変わった");
    await expect(row(app, 2)).toContainText("ずれ");
    await expect(row(app, 7)).toContainText("ずれ");
    await expect(outcome(app)).toContainText("もう一度確かめて");
    await pointRow(app, 1).click();
    await changeValue(app, "px", "-1.8");
    await step("match").click();
    await expect(outcome(app)).not.toContainText("もう一度確かめて");

    await apply(app).click();
    await expect(part(app, "settings")).not.toContainText("仮のもの");
    await expect(now).toContainText("輪郭で確かめる");
    await expect(step("match")).toContainText("1/1");
    await now.click();
    await expect(value(app, "pattern")).toHaveValue("outline");
    await saved(app);
    const { scene } = await savedStage(page);
    expect(scene.solids).toHaveLength(2);
    expect(scene.projectors).toHaveLength(1);
    expect(scene.projectors[0]).not.toHaveProperty("rough");
    for (const [i, x] of scene.projectors[0].pos.entries())
      expect(Math.abs(x - real.pos[i]!)).toBeLessThan(0.03);
    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    await expect(part(app, "guide")).toBeHidden();
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("合わせていないプロジェクタは、保存して開き直しても仮のものと分かる (#1144)", async ({
    page,
  }) => {
    const app = await openEditor(page, false, {
      ...exhibition,
      projectors: exhibition.projectors.map((p, i) =>
        i ? p : { ...p, rough: true }
      ),
    });
    const edit = page.url();
    const rough = page
      .locator("[data-stage-info]")
      .getByText("会場で合わせていないプロジェクタ 1 台");
    await page.goto(edit.replace(/\/edit$/, ""));
    await expect(rough).toBeVisible();
    await page.goto(edit);
    await expect(part(app, "guide")).toBeVisible();
    await part(app, "tree").locator("button[data-projector]").first().click();
    await part(app, "settings").locator("[data-keep]").click();
    await expect(part(app, "settings")).not.toContainText("仮のもの");
    // 位置は変わらないので、版は進まない。
    expect(await saved(app)).toBe(1);
    await page.goto(edit.replace(/\/edit$/, ""));
    await expect(page.locator("[data-stage-info]")).toBeVisible();
    await expect(rough).toHaveCount(0);
  });

  test("点を足した直後に入れた十字の位置が、入れる前の見当に戻らない", async ({
    page,
  }) => {
    const app = await start(page);
    await place(app, corners[0]!);
    await aim(app, hit(corners[0]!));
    await panel(app).locator("[data-match-set]").click();
    // 欄の組み立て直しの後に遅れて届く知らせより先に入れる。
    const kept = await panel(app).evaluate(async (host) => {
      host.querySelector<HTMLButtonElement>("[data-match-add]")!.click();
      const field = (axis: number) =>
        host.querySelector<HTMLInputElement>(
          `[data-k="match-px"][data-axis="${axis}"]`
        )!;
      for (const [axis, x] of ["123", "456"].entries()) {
        field(axis).value = x;
        field(axis).dispatchEvent(new Event("input", { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      return [field(0).value, field(1).value];
    });
    expect(kept).toEqual(["123", "456"]);
  });

  test("足りない・平らに偏る・取り違えたときは、直し方を示して設定を変えない", async ({
    page,
  }) => {
    // 8 点を 1 つずつ合わせるので、手元で 11 秒、混んだ runner では 30 秒を越える。
    test.slow();
    const app = await start(page);
    const wall: Vec3[] = [
      [-1.8, 1.4, -3],
      [1.5, 1.6, -3],
      [1.5, 0.2, -3],
      [-1, 0.4, -3],
      [0, 1.2, -3],
      [0.6, 0.8, -3],
    ];
    await match(
      app,
      wall.map((at) => [at, hit(at)])
    );
    await expect(outcome(app)).toContainText("平らな面に偏っている");
    await expect(apply(app)).toBeDisabled();
    // 手前の点を足せば決まる。
    await panel(app).locator("[data-match-add]").click();
    await place(app, corners[3]!);
    await aim(app, hit(corners[3]!));
    await panel(app).locator("[data-match-set]").click();
    await panel(app).locator("[data-match-add]").click();
    await place(app, corners[6]!);
    await aim(app, hit(corners[6]!));
    await panel(app).locator("[data-match-set]").click();
    await expect(apply(app)).toBeEnabled();
    // 2番だけ、別の角に合わせてしまった。
    await row(app, 2).click();
    await aim(app, hit([1.5, 1, -3]));
    await expect(outcome(app)).toContainText("点2だけが");
    // 模型の点を変えると、合わせ直すまで使わない。
    await place(app, [1.5, 1, -3]);
    await expect(row(app, 2)).toContainText("合わせていない");
    await expect(outcome(app)).not.toContainText("点2だけが");
    expect(await saved(app)).toBe(1);
  });

  test("テスト図形の窓で十字を動かして合わせ、暗くでき、閉じたら分かる", async ({
    page,
  }) => {
    const app = await start(page);
    const state = part(app, "output-state");
    await expect(state).toHaveText("テスト図形の窓は閉じています。");
    await place(app, corners[0]!);
    const opened = page.waitForEvent("popup");
    await panel(app).locator("[data-output]").click();
    const output = await opened;
    await output.setViewportSize({ width: 960, height: 540 });
    const ratio = await output.evaluate(() => devicePixelRatio);
    await expect(state).toContainText(
      `窓は ${960 * ratio}×${540 * ratio} 画素`
    );
    const px = (axis: number) =>
      panel(app).locator(`[data-k="match-px"][data-axis="${axis}"]`);
    // 窓に描かれた画素の明るさ。
    const light = (x: number, y: number) =>
      output.evaluate(
        ([x, y]) =>
          document
            .querySelector("canvas")!
            .getContext("2d")!
            .getImageData(x!, y!, 1, 1).data[0],
        [x, y]
      );
    await output.mouse.move(300, 200);
    await output.mouse.down();
    await output.mouse.move(400, 250);
    await output.mouse.up();
    await expect(px(0)).toHaveValue("800");
    await expect(px(1)).toHaveValue("500");
    await output.keyboard.press("ArrowRight");
    await output.keyboard.press("Shift+ArrowUp");
    await expect(px(0)).toHaveValue("801");
    await expect(px(1)).toHaveValue("490");
    expect(await light(801, 490)).toBe(255);
    expect(await light(800, 500)).toBe(0);
    await output.keyboard.press("b");
    await expect(value(app, "pattern")).toHaveValue("black");
    expect(await light(801, 490)).toBe(0);
    await output.keyboard.press("b");
    expect(await light(801, 490)).toBe(255);
    await output.keyboard.press("Enter");
    await expect(row(app, 1)).toContainText("合わせた");
    // 模型の輪郭と格子に切り替える。
    const drawn = () =>
      output.evaluate(() => {
        const c = document.querySelector("canvas")!;
        const { data } = c
          .getContext("2d")!
          .getImageData(0, 0, c.width, c.height);
        return data.filter((n, i) => i % 4 === 0 && n > 128).length;
      });
    const cross = await drawn();
    await value(app, "pattern").selectOption("outline");
    expect(await drawn()).toBeGreaterThan(cross * 3);
    await value(app, "pattern").selectOption("grid");
    expect(await light(0, 540)).toBeGreaterThan(0);
    // 別の物を選ぶと、前の図形を残さない。
    await pointRow(app, 1)
      .or(part(app, "tree").locator("button[data-code]"))
      .first()
      .click();
    await expect.poll(drawn).toBe(0);
    await part(app, "tree").locator("button[data-projector]").first().click();
    await output.close();
    await expect(state).toHaveText("テスト図形の窓は閉じています。");
    expect(await saved(app)).toBe(1);
  });

  test("窓を止められたら、許可の仕方を案内する", async ({ page }) => {
    await page.addInitScript(() => (window.open = () => null));
    const app = await start(page);
    await panel(app).locator("[data-output]").click();
    await expect(part(app, "output-state")).toContainText(
      "ポップアップを許可してから"
    );
  });
});

test.describe("ディスプレイ (#1149)", () => {
  const settings = (app: Locator) => part(app, "settings");
  const value = (app: Locator, key: string) =>
    settings(app).locator(`[data-k="${key}"]`);
  const displayRow = (app: Locator) =>
    part(app, "projectors").locator("button[data-solid]");

  test("ディスプレイ1台だけのステージを、保存・再編集・複製でき、どの画面でも出力を1台と数える", async ({
    page,
  }) => {
    const app = await openEditor(page, true);
    await addItem(app, "display");
    await expect(part(app, "projector-count")).toHaveText("2 台");
    await expect(displayRow(app)).toContainText("ディスプレイ 2");
    // プロジェクタと部屋を消しても、自分で映るので成り立つ。
    await part(app, "tree").locator("button[data-projector]").click();
    await page.keyboard.press("Delete");
    await part(app, "tree").locator("button[data-room]").click();
    await page.keyboard.press("Delete");
    await expect(part(app, "projector-count")).toHaveText("1 台");
    await expect(displayRow(app)).toContainText("ディスプレイ 1");
    await expect(part(app, "pview-tabs").locator("button")).toHaveText([
      "出力 1",
    ]);
    // 最後の出力は消せない。
    await displayRow(app).click();
    await settings(app).locator("[data-remove-display]").click();
    await expect(part(app, "status")).toContainText("1台は必要です");
    await app.locator('[data-control="name"]').fill("画面だけの展示");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    await saved(app);
    const { id, scene } = await savedStage(page);
    expect(scene.projectors).toEqual([]);
    expect(scene.solids).toHaveLength(1);
    await page.reload();
    await expect(app).toHaveAttribute("data-ready", "true");
    await expect(displayRow(app)).toHaveCount(1);
    expect(await saved(app)).toBe(1);

    await page.goto("/stages/" + id);
    await expect(page.locator("[data-stage-info]")).toContainText("出力 1 台");
    await expect(page.locator("[data-stage-info]")).toContainText(
      "1920 × 1080"
    );
    await page.goto("/stages/new?from=" + id);
    await expect(app).toHaveAttribute("data-ready", "true");
    await rename(app, "写し");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    expect((await savedStage(page)).scene).toEqual(scene);
  });

  test("平らな面に映すプロジェクタは、ディスプレイと見分けられ、番号と面の数が Cast とそろう (#1521)", async ({
    page,
  }) => {
    const flat = (code: string, x: number) => ({
      code,
      name: "プロジェクタの画面",
      kind: "display" as const,
      params: { w: 4, h: 2.25 },
      pos: [x, 1.6, 0] as [number, number, number],
      rot: [0, 0, 0] as [number, number, number],
      pixels: [1920, 1080] as [number, number],
    });
    // 1 台目と 3 台目を壁に重ねて並べ、2 台目だけを立体に当てる。
    const app = await openEditor(page, false, {
      ...exhibition,
      rooms: [],
      points: [],
      solids: [
        { ...flat("DP1", 0), name: "ディスプレイ", pos: [5, 1.6, 0] },
        flat("PS1", -1),
        flat("PS3", 1),
      ],
      projectors: [{ ...exhibition.projectors[0]!, code: "PJ2" }],
    });
    const rows = part(app, "projectors").locator("button");
    await expect(rows).toContainText([
      "プロジェクタの画面 1",
      "PJ 2",
      "プロジェクタの画面 3",
      "ディスプレイ 4",
    ]);
    const tabs = part(app, "pview-tabs").locator("button");
    await expect(tabs).toHaveText(["出力 1", "出力 2", "出力 3", "出力 4"]);
    await tabs.first().click();
    await expect(tabs.first()).toHaveAttribute("aria-pressed", "true");
    await expect(part(app, "pview-cap")).toHaveText("プロジェクタに送る映像");
    // 複製しても、同じ番号は付かない。
    await rows.first().click();
    await settings(app).locator("[data-copy-display]").click();
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(3)).toContainText("プロジェクタの画面 4");
    await settings(app).getByText("プロジェクタの画面を削除").click();
    await expect(rows).toHaveCount(4);

    await page.goto(page.url().replace(/\/edit$/, ""));
    await expect(page.locator("[data-stage-info]")).toContainText("出力 4 台");
    // 重ねた 2 台は、つながった 1 面と数える。
    await expect(page.locator("[data-face-count]")).toHaveText("投影面 2 面");
  });

  test("縦置き・型・解像度・複製を設定し、横置きと縦置きの2台を別の出力にする", async ({
    page,
  }) => {
    const app = await openEditor(page);
    await addItem(app, "display");
    await value(app, "name").fill("左の画面");
    await value(app, "name").press("Tab");
    await value(app, "inch").fill("40");
    await value(app, "inch").press("Tab");
    await expect(value(app, "w")).toHaveValue("0.886");
    await settings(app).locator("[data-copy-display]").click();
    await expect(displayRow(app)).toHaveCount(2);
    await settings(app).locator("[data-turn-display]").click();
    await expect(value(app, "h")).toHaveValue("0.886");
    await expect(value(app, "width")).toHaveValue("1080");
    await expect(value(app, "height")).toHaveValue("1920");
    await expect(part(app, "pview-res")).toHaveText("1080×1920");
    // 実寸だけを変えると、縦横比の違いを知らせる。
    await changeValue(app, "w", "0.886");
    await expect(settings(app)).toContainText("縦横比が違います");
    await changeValue(app, "w", "0.498");
    await expect(settings(app)).not.toContainText("縦横比が違います");
    await saved(app);
    const { scene } = await savedStage(page);
    const [left, right] = scene.solids.slice(-2);
    expect([left.code, left.name, left.pixels]).toEqual([
      "DP1",
      "左の画面",
      [1920, 1080],
    ]);
    expect([right.code, right.pixels]).toEqual(["DP2", [1080, 1920]]);
    // 送る映像の大きさと名前だけなら、面の形は変わらない。
    await changeValue(app, "width", "2160");
    await changeValue(app, "height", "3840");
    await saved(app);
    expect((await savedStage(page)).shapeVersion).toBe(2);
    // 消した番号は使い回さない。
    await settings(app).locator("[data-remove-display]").click();
    await addItem(app, "display");
    await saved(app);
    expect((await savedStage(page)).scene.solids.at(-1).code).toBe("DP3");
  });

  test("プロジェクタの光を遮って背後に影を作り、画面に当たる光を知らせる", async ({
    page,
  }) => {
    const scene = {
      ...exhibition,
      solids: exhibition.solids.filter((s) => s.code === "奥"),
      projectors: [
        {
          ...exhibition.projectors[0]!,
          pos: [0, 1.5, 3] as Vec3,
          target: [0, 1.5, -3] as Vec3,
          throwRatio: 2,
        },
      ],
    };
    const app = await openEditor(page, false, scene);
    // 開いただけでは何も変わらない。
    expect(await saved(app)).toBe(1);
    const wall = part(app, "tree").locator('button[data-code="奥"]');
    const share = async () => {
      await wall.click();
      return Number(
        (await wall.locator(".se-chip").first().getAttribute("title"))!.match(
          /(\d+)%/
        )![1]
      );
    };
    const before = await share();
    await addItem(app, "display");
    await expect(settings(app)).toContainText("光が画面に当たっています");
    await expect(part(app, "facecount")).toHaveText("1 面");
    expect(await share()).toBeLessThan(before);
    // 光の外へ動かすと、影も知らせも消える。
    await displayRow(app).click();
    await changeValue(app, "px", "6");
    await expect(settings(app)).not.toContainText("光が画面に当たっています");
    expect(await share()).toBe(before);
  });
});
