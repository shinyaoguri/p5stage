import { expect, test } from "@playwright/test";

const url = "/design#trial-grid-caption";
const root = "#trial-grid-caption";

test("同じ作品を 4 密度で比べ、直下の札も画像と 1 つのリンクにする", async ({
  page,
}) => {
  await page.goto(url);
  const trial = page.locator(root);
  const list = trial.locator(".grid");
  await expect(list).toBeVisible({ timeout: 3000 });
  const stored = () =>
    page.evaluate(() => localStorage.getItem("p5stage:sketch-grid-size"));
  const before = await stored();
  for (const width of [1240, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    for (const size of ["xs", "s", "m", "l"]) {
      await trial.getByRole("combobox").selectOption(size);
      let cols = 0;
      for (const [option, gap] of [
        ["A", 0],
        ["B", 8],
        ["C", 6],
      ] as const) {
        await trial.locator(`[value="${option}"]`).check();
        const data = await list.evaluate((el) => {
          const cards = [...el.querySelectorAll("a.card")].filter(
            (c) => c.getClientRects().length
          );
          const box = (e: Element) => e.getBoundingClientRect();
          const image = box(cards[0]!.querySelector(".thumb-box")!);
          const caption = box(cards[0]!.querySelector(".card-caption")!);
          const firstRow = cards.filter(
            (c) => Math.abs(box(c).y - image.y) < 1
          );
          return {
            columns: firstRow.length,
            square: Math.abs(image.width - image.height) < 1,
            gap: caption.top - image.bottom,
            between:
              box(cards[firstRow.length]!).top -
              Math.max(...firstRow.map((c) => box(c).bottom)),
            overflow: el.scrollWidth - el.clientWidth,
          };
        });
        if (option === "A") cols = data.columns;
        expect(data.columns).toBe(cols);
        expect(data.square).toBe(true);
        expect(data.overflow).toBeLessThanOrEqual(1);
        if (!gap) expect(data.gap).toBeLessThan(0);
        else expect(data.gap).toBe(gap);
        expect(data.between).toBeCloseTo(gap ? 32 : 2, 0);
      }
    }
  }
  expect(await stored()).toBe(before);
  await expect(list.locator("a.card:visible")).toHaveCount(30);
  await trial.getByRole("button", { name: "さらに表示" }).click();
  await expect(list.locator("a.card:visible")).toHaveCount(36);
  await expect(
    list.locator("a.card a, a.card button, .grid-crosses")
  ).toHaveCount(0);
  await expect(list.locator("[data-working-mark]")).toBeVisible();
  await expect(list.locator("[data-studio-live-mark]")).toBeVisible();
});

test("題から画像に入ると下辺から描き、Tab は次の作品へ進む", async ({
  page,
}) => {
  await page.goto(url);
  const trial = page.locator(root);
  await trial.locator('[value="B"]').check();
  const cards = trial.locator("a.card");
  const first = cards.first();
  await first.locator(".card-title").hover();
  await expect(trial.locator(".card-hover-frame")).toHaveCount(0);
  await first.locator(".thumb-box").hover();
  const frame = first.locator(".card-hover-frame");
  await expect(frame).toHaveCount(1);
  expect(
    await frame.evaluate((e) =>
      Number(getComputedStyle(e).getPropertyValue("--dash-start"))
    )
  ).toBeCloseTo(-2.5, 1);
  await page.mouse.move(0, 0);
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(trial.locator("output")).toContainText(
    await cards.nth(1).locator(".card-title").innerText()
  );
  const video = trial.locator("video");
  await video.scrollIntoViewIfNeeded();
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(video).toBeHidden();
  await first.locator(".thumb-box").hover();
  await expect(frame.locator("rect")).toHaveCSS("animation-name", "none");
});

test.describe("札のタッチ", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("タップで題と画像から同じ作品を選べる", async ({ page }) => {
    await page.goto(url);
    const trial = page.locator(root);
    await trial.locator('[value="C"]').check();
    const first = trial.locator("a.card").first();
    for (const part of [".card-title", ".thumb-box"]) {
      await first.locator(part).tap();
      await expect(trial.locator("output")).toContainText(
        await first.locator(".card-title").innerText()
      );
      await expect(trial.locator(".card-hover-frame")).toHaveCount(0);
    }
  });
});
