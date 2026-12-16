/**
 * 見本帳のステージエディタの案 C (3D) (#967 / 面の Issue は #906、ADR 0150)。
 * 立体の面ごとの当たり方が一覧に出ること、プロジェクタを動かすと当たり方が計算し直されること、
 * 立体を足す・消すこと、投影に効く変更で版が進むこと、狭い幅で収まること、three.js が
 * ほかのページに配られないことを見る。案を実装して試行を消すときに一緒に消す。
 *
 * WebGL が使えない環境でも、当たり方は CPU で計算するので一覧と欄は同じに動く。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

async function openTrial(page: Page): Promise<Locator> {
  await page.goto("/design#trial-stage-editor");
  const app = page.locator(
    '#trial-stage-editor .design-trial-option[data-option="C"] [data-part="app"]'
  );
  await expect(app).toHaveAttribute("data-ready", "true");
  return app;
}

const part = (app: Locator, name: string) =>
  app.locator(`[data-part="${name}"]`);
const coverage = async (app: Locator) =>
  Number(await app.getAttribute("data-coverage"));

test.describe("ステージエディタの案 C (3D) (#906 / ADR 0150)", () => {
  test("面ごとに、どのプロジェクタから何 % 当たるかが一覧と欄に出る", async ({
    page,
  }) => {
    const app = await openTrial(page);
    const tree = part(app, "tree");

    await expect(part(app, "version")).toHaveText("版 4");
    await expect(part(app, "status")).toHaveText("保存済み · 版 4");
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

  test("プロジェクタを動かすと当たり方を計算し直し、投影に効く変更として版が進む", async ({
    page,
  }) => {
    const app = await openTrial(page);
    const pj = part(app, "tree").locator('button[data-code="PJ1"]');
    await pj.click();
    await expect(pj).toHaveAttribute("aria-pressed", "true");

    const before = await coverage(app);
    const x = part(app, "inspector").locator('input[data-k="px"]');
    await x.fill("-1.5");
    await x.dispatchEvent("change");
    await expect.poll(() => coverage(app)).toBeGreaterThan(before);

    const status = part(app, "status");
    await expect(status).toHaveAttribute("data-dirty", "projection");
    await expect(status).toContainText("保存すると版 5 になる");
    await app.locator('[data-control="save"]').click();
    await expect(status).toHaveText("保存済み · 版 5");
    await expect(part(app, "version")).toHaveText("版 5");
  });

  test("客席の目安は見た目だけの変更で、保存しても版は進まない", async ({
    page,
  }) => {
    const app = await openTrial(page);
    await part(app, "tree").locator("button[data-seat]").click();
    const first = part(app, "inspector").locator("input[data-k]").first();
    await first.fill("0.5");
    await first.dispatchEvent("change");

    const status = part(app, "status");
    await expect(status).toHaveAttribute("data-dirty", "look");
    await app.locator('[data-control="save"]').click();
    await expect(status).toHaveText("保存済み · 版 4");
  });

  test("棚から立体を足し、Delete で消せる。部屋の面は消えない", async ({
    page,
  }) => {
    const app = await openTrial(page);
    const tree = part(app, "tree");
    const solids = tree.locator("button[data-solid]");
    const count = await solids.count();

    await part(app, "shelf").locator('[data-add="box"]').click();
    await expect(solids).toHaveCount(count + 1);
    const added = solids.last();
    await expect(added).toHaveAttribute("aria-pressed", "true");
    await expect(part(app, "status")).toHaveAttribute(
      "data-dirty",
      "projection"
    );

    await added.press("Delete");
    await expect(solids).toHaveCount(count);

    const back = tree.locator('button[data-face][data-code="奥"]');
    await back.click();
    await back.press("Delete");
    await expect(back).toBeVisible();
  });

  test("面の色の切り替えは押した 1 つだけが押された状態になり、当たり方では凡例が出る", async ({
    page,
  }) => {
    const app = await openTrial(page);
    const modes = part(app, "modes");
    const coverageMode = modes.locator('[data-mode="1"]');
    await coverageMode.click();
    await expect(coverageMode).toHaveAttribute("aria-pressed", "true");
    await expect(modes.locator('[aria-pressed="true"]')).toHaveCount(1);
    await expect(part(app, "legend")).toBeVisible();

    await modes.locator('[data-mode="2"]').click();
    await expect(coverageMode).toHaveAttribute("aria-pressed", "false");
    await expect(part(app, "legend")).toBeHidden();
  });

  test("初回の場面は部屋とプロジェクタ 1 台で始まり、保存すると版 1 になる", async ({
    page,
  }) => {
    const app = await openTrial(page);
    await page
      .locator(
        '#trial-stage-editor input[name="stage-editor-scene"][value="first"]'
      )
      .check();
    await expect(part(app, "title")).toHaveText("ステージを作る");
    const tree = part(app, "tree");
    await expect(tree.locator("button[data-projector]")).toHaveCount(1);
    await expect(tree.locator("button[data-solid]")).toHaveCount(0);

    const status = part(app, "status");
    await expect(status).toHaveText("保存すると版 1 のステージになる");
    await app.locator('[data-control="save"]').click();
    await expect(status).toHaveText("保存済み · 版 1");
  });

  test("狭い幅ではビューを先に縦へ積み、横にはみ出さない", async ({ page }) => {
    const app = await openTrial(page);
    await page
      .locator(
        '#trial-stage-editor input[name="stage-editor-width"][value="narrow"]'
      )
      .check();
    const viewport = part(app, "viewport");
    const tree = part(app, "tree");
    await expect
      .poll(async () => {
        const v = await viewport.boundingBox();
        const t = await tree.boundingBox();
        return v && t ? t.y - v.y : -1;
      })
      .toBeGreaterThan(0);
    expect(
      await app.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);
  });

  test("three.js は見本帳でだけ読み込み、ほかのページには配らない", async ({
    page,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    expect(
      requested.filter((url) => url.includes("stage-editor-scene"))
    ).toEqual([]);
  });
});
