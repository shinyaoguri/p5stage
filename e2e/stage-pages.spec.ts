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

test("一般公開ではナビと棚からステージが消え、一覧と共有した URL は開ける (#1168)", async ({
  page,
}) => {
  await page.goto("/edit");
  await login(page);
  const stage = await save(page, "public");
  for (const [environment, count] of [
    ["beta", 1],
    ["production", 0],
  ] as const) {
    await page.setExtraHTTPHeaders({ "X-Test-Environment": environment });
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "サイト", exact: true });
    await expect(nav.getByRole("link", { name: "作品" })).toHaveCount(1);
    await expect(
      nav.getByRole("link", { name: "ステージ", exact: true })
    ).toHaveCount(count);
    const shelf = (name: string) =>
      page.getByRole("region", { name, exact: true });
    await expect(shelf("スタジオ")).toHaveCount(1);
    await expect(shelf("ステージ")).toHaveCount(count);
    await page.goto("/@" + stage.owner);
    await expect(page.locator("#public-stages")).toHaveCount(count);
  }
  for (const [path, heading] of [
    ["/stages", "ステージ"],
    ["/stages/" + stage.id, stage.name],
  ] as const) {
    expect((await page.goto(path))?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: heading })
    ).toBeVisible();
  }
});
