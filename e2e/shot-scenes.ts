import { expect, type Page } from "@playwright/test";

export async function openDesignMenu(page: Page) {
  const panel = page.locator("#design-menu-dynamic-panel");
  await page.locator("#design-menu-dynamic > button").click();
  await expect(panel).toBeVisible();
  await expect
    .poll(() =>
      panel.evaluate((el) => el.getAnimations({ subtree: true }).length)
    )
    .toBe(0);
  return panel;
}

export async function openGrid(page: Page) {
  // 30 件持つ群れの作者で、列数を変えても交点に十字が出ないことを見る (#1033)。
  const CROWD = "/@e2e-crowd";
  const sizes = page.getByRole("group", { name: "作品の大きさ" });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(CROWD);
  await expect(sizes).toBeVisible();
  return sizes;
}

export async function hoverGridCard(page: Page) {
  const card = page.locator("a.card").nth(1);
  await card.hover();
  await expect(card.locator(".card-caption")).toHaveCSS("opacity", "1");
  return card;
}
