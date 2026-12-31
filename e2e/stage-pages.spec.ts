import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { login, loginAsSecondViewer } from "./helpers";
import { WEB_ORIGIN, CAST_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";

async function save(page: Page, visibility: string) {
  const name = "白い箱 " + randomUUID().slice(0, 8);
  const res = await page.request.post("/api/stages", {
    headers: { Origin: WEB_ORIGIN },
    data: { name, visibility, scene: exhibition },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as { owner: string; name: string; id: string };
}
test("公開だけを一覧と持ち主に掲載し、限定公開は URL から複製できる", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "public");
  const hidden = await save(page, "unlisted");
  await page.goto("/stages");
  const mine = page.getByRole("link", { name: "自分の公開ステージ" });
  await mine.click();
  const link = page.getByRole("link", { name: new RegExp(stage.name) }).first();
  await expect(link).toBeVisible();
  await expect(page.locator("body")).not.toContainText(hidden.name);
  await expect(link.locator("[data-stage-diagram]")).toHaveAttribute(
    "data-ready",
    "true"
  );
  await link.press("Enter");
  await expect(page).toHaveURL(WEB_ORIGIN + "/stages/" + stage.id);
  await expect(page.getByRole("link", { name: "編集する" })).toHaveAttribute(
    "href",
    "/stages/" + stage.id + "/edit"
  );
  await expect(page.getByRole("link", { name: "Cast で開く" })).toHaveAttribute(
    "href",
    CAST_ORIGIN + "/?stage=" + stage.id
  );
  await expect(page.locator("[data-stage-info]")).toContainText(
    "1920 × 1080 (16∶9)"
  );
  await page.getByRole("link", { name: "一覧に戻る" }).click();
  await expect(page).toHaveURL(
    WEB_ORIGIN + "/stages?owner=" + stage.owner + "#stage-" + stage.id
  );
  await expect(link).toBeFocused();
  await link.press("Enter");
  await page
    .getByRole("link", { name: "@" + stage.owner, exact: true })
    .click();
  await expect(page.locator("#public-stages")).toContainText(stage.name);
  await expect(page.locator("body")).not.toContainText(hidden.name);
  await page.context().clearCookies();
  const res = await page.goto("/stages/" + hidden.id);
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex/
  );
  await expect(page.getByRole("heading", { name: hidden.name })).toBeVisible();
  await expect(page.getByRole("link", { name: "編集する" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "複製する" })).toHaveAttribute(
    "href",
    "/stages/new?from=" + hidden.id
  );
  await page.getByRole("button", { name: "上から" }).press("Enter");
  await expect(page.locator("[data-stage-diagram]")).toHaveAttribute(
    "data-view",
    "top"
  );
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(WEB_ORIGIN + "/stages");
  expect((await page.goto("/stages/missing"))?.status()).toBe(404);
});
test("ステージのページの模型は、開いてすぐ引いて回せる (#1629)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.text().includes("Shader Error")) errors.push(msg.text());
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "unlisted");
  await page.goto("/stages/" + stage.id);
  const model = page.locator("[data-stage-diagram]");
  await expect(model).toHaveAttribute("data-turnable", "");
  await expect(model).toHaveAttribute("data-view", "all");
  const angle = (name: string) => page.getByRole("button", { name });
  const box = (await model.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const looks = async () => (await model.screenshot()).toString("base64");

  // 押していない模型の上では、スクロールをページに渡す。
  const first = await looks();
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => scrollTo(0, 0));
  await expect(model).toHaveAttribute("data-view", "all");

  await page.mouse.down();
  await page.mouse.move(x + 160, y + 20, { steps: 4 });
  await page.mouse.up();
  await expect(model).toHaveAttribute("data-view", "free");
  await expect(angle("全体")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(looks).not.toBe(first);

  // 視点のボタンで、最初の向きに戻る。
  await angle("全体").click();
  await expect(model).toHaveAttribute("data-view", "all");
  await page.mouse.move(0, 0);
  await model.focus();
  await model.blur();
  await expect.poll(looks).toBe(first);

  await model.press("ArrowLeft");
  await expect(model).toHaveAttribute("data-view", "free");
  await model.press("Escape");
  await expect(page).toHaveURL(WEB_ORIGIN + "/stages");
  expect(errors).toEqual([]);
});

test("サンプルの映像に替えると動き続け、出力の色に戻すと止まる (#1633)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.text().includes("Shader Error")) errors.push(msg.text());
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "unlisted");
  await page.goto("/stages/" + stage.id);
  const model = page.locator("[data-stage-diagram]");
  await expect(model).toHaveAttribute("data-turnable", "");
  const samples = page.getByLabel("サンプルの映像");
  const looks = async () => (await model.screenshot()).toString("base64");

  // 動きを減らす設定では、どの映像も 1 コマの絵になる。絵は 6 つとも違う。
  const names = await samples.locator("option").allInnerTexts();
  const seen = new Set<string>();
  for (const label of names) {
    await samples.selectOption({ label });
    await expect.poll(async () => seen.has(await looks())).toBe(false);
    const still = await looks();
    expect(await looks()).toBe(still);
    seen.add(still);
  }
  expect(seen.size).toBe(6);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await samples.selectOption({ label: "▶ 流れる色" });
  const flowing = await looks();
  await expect.poll(looks).not.toBe(flowing);
  await samples.selectOption({ label: "出力の色" });
  await expect.poll(async () => seen.has(await looks())).toBe(true);
  expect(errors).toEqual([]);
});

test("WebGL を使えない端末では、ステージのページに略図を出す (#1629)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "unlisted");
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof original>
    ) {
      return args[0].startsWith("webgl") ? null : original.apply(this, args);
    } as typeof original;
  });
  await page.goto("/stages/" + stage.id);
  const model = page.locator("[data-stage-diagram]");
  await expect(model).toHaveAttribute("data-ready", "true");
  await expect(model).not.toHaveAttribute("data-turnable");
  await expect(page.getByLabel("サンプルの映像")).toBeHidden();
  await expect(page.locator("[data-face-count]")).toHaveText(/投影面 \d+ 面/);
  await page.getByRole("button", { name: "上から" }).click();
  await expect(model).toHaveAttribute("data-view", "top");
});

test("模型を並べる一覧 A と、幅に合わせて操作を横と下に置く詳細 B", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "public");
  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const fits = async () =>
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(1);
    await page.goto("/stages");
    const link = page
      .getByRole("link", { name: new RegExp(stage.name) })
      .first();
    await expect(link).toBeVisible();
    await fits();
    await link.click();
    const diagram = page.locator("[data-stage-diagram]");
    await expect(diagram).toHaveAttribute("data-ready", "true");
    const a = await diagram.boundingBox();
    const b = await page.locator("[data-stage-info]").boundingBox();
    expect(a && b && b.x >= a.x + a.width - 1).toBe(width === 1280);
    await fits();
    await page.getByRole("link", { name: "一覧に戻る" }).click();
    await expect(
      page.getByRole("link", { name: "自由に作る" })
    ).toHaveAttribute("href", "/stages/new");
  }
});

test("トップの4件は幅に応じて整列し、模型から詳細を開ける", async ({
  page,
}) => {
  await page.goto("/edit");
  await loginAsSecondViewer(page);
  for (let i = 0; i < 4; i++) await save(page, "public");
  const hidden = await save(page, "unlisted");
  const shelf = page.getByRole("region", { name: "ステージ", exact: true });
  for (const [width, columns] of [
    [1440, 4],
    [960, 2],
    [390, 1],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(shelf).not.toContainText(hidden.name);
    const cards = shelf.locator("a[data-stage]");
    await expect(cards).toHaveCount(4);
    await shelf.scrollIntoViewIfNeeded();
    await expect(cards.first().locator("canvas")).toHaveAttribute(
      "data-ready",
      "true"
    );
    const bounds = await cards.evaluateAll((links) =>
      links.map((link) => link.getBoundingClientRect())
    );
    expect(new Set(bounds.map((box) => box.left)).size).toBe(columns);
    expect(new Set(bounds.map((box) => box.top)).size).toBe(4 / columns);
    expect(bounds.every((box) => box.left >= 0 && box.right <= width)).toBe(
      true
    );
  }
  const first = shelf.locator("a[data-stage]").first();
  const id = await first.getAttribute("data-stage");
  await first.press("Enter");
  await expect(page).toHaveURL(WEB_ORIGIN + "/stages/" + id);
  await expect(
    page
      .getByRole("navigation", { name: "サイト", exact: true })
      .getByRole("link", { name: "ステージ", exact: true })
  ).not.toHaveAttribute("aria-current");
});
