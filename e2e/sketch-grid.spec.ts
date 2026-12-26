/**
 * 作品の一覧の並び (#417 / ADR 0064 追記「一覧」)。
 *
 * 密度と列数、札の反転、交点に印がなく、進入点から白枠が伸びることを確認する。
 *
 * 見るのは群れの作者 (`e2e-crowd` — e2e/seed.sql) のページ。公開作品をちょうど 30 件持ち、
 * 並行する spec が件数を動かさない (paging.spec.ts と同じ理由)。
 */

import { expect, test, type Page } from "@playwright/test";
import { setTheme } from "./theme";

const CROWD_PATH = "/@e2e-crowd";
const STORAGE_KEY = "p5stage:sketch-grid-size";

function items(page: Page) {
  return page.locator("[data-infinite-items] > li");
}

/** 並んだ列の数 (1 行目の作品の数)。 */
async function columnCount(page: Page): Promise<number> {
  return items(page).evaluateAll((lis) => {
    const top = lis[0]!.getBoundingClientRect().top;
    return lis.filter(
      (li) => Math.abs(li.getBoundingClientRect().top - top) < 1
    ).length;
  });
}

test.describe("作品の一覧の並び", () => {
  test.use({ viewport: { width: 1240, height: 900 } });

  test("大きさを選ぶと列の数が変わり、再読み込みしても覚えている", async ({
    page,
  }) => {
    await page.goto(CROWD_PATH);
    const sizes = page.getByRole("group", { name: "作品の大きさ" });
    await expect(sizes).toBeVisible();

    // 初期値は小。
    await expect(
      sizes.getByRole("button", { name: "小", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    const small = await columnCount(page);

    await sizes.getByRole("button", { name: "大", exact: true }).click();
    await expect(
      sizes.getByRole("button", { name: "大", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => columnCount(page)).toBeLessThan(small);
    const large = await columnCount(page);
    expect(
      await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)
    ).toBe("l");

    await page.reload();
    await expect(
      sizes.getByRole("button", { name: "大", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    expect(await columnCount(page)).toBe(large);

    await sizes.getByRole("button", { name: "極小", exact: true }).click();
    await expect.poll(() => columnCount(page)).toBeGreaterThan(small);
  });

  test("4 段階と狭幅で交点に印を置かず、ホバーで寸法も間隔も変えない", async ({
    page,
  }) => {
    await page.goto(CROWD_PATH);
    const sizes = page.getByRole("group", { name: "作品の大きさ" });
    const card = page.locator("a.card").first();
    const layout = () =>
      card.evaluate((link) => {
        const box = link.getBoundingClientRect();
        const caption = link
          .querySelector(".card-caption")!
          .getBoundingClientRect();
        const grid = getComputedStyle(link.closest("ul")!);
        return {
          width: box.width,
          height: box.height,
          columns: grid.gridTemplateColumns,
          gap: grid.gap,
          left: caption.left - box.left,
          bottom: box.bottom - caption.bottom,
        };
      });
    for (const size of ["極小", "小", "中", "大"]) {
      await sizes.getByRole("button", { name: size, exact: true }).click();
      await page.evaluate(() => document.fonts.ready);
      const before = await layout();
      expect(before.width).toBeCloseTo(before.height, 1);
      expect(before).toMatchObject({ gap: "2px", left: 10, bottom: 10 });
      expect(
        await page.locator(".grid-crosses, [data-grid-crosses]").count()
      ).toBe(0);
      await card.hover();
      await expect(card.locator(".card-hover-frame")).toBeVisible();
      expect(await layout()).toEqual(before);
    }
    await sizes.getByRole("button", { name: "小", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => columnCount(page)).toBe(2);
    await expect(page.locator(".grid-crosses")).toHaveCount(0);
  });

  test("進入点から両方向に伸び、途中で隣に移れば新しい起点で描く", async ({
    page,
  }) => {
    await page.goto(CROWD_PATH);
    // 遅い端末でも 200ms の動きが終わる前に途中の実際の線を検査する。
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        ".card-hover-frame rect { animation-play-state: paused !important; }"
      );
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    const cards = page.locator("a.card");
    const first = cards.first();
    await first.scrollIntoViewIfNeeded();
    const box = (await first.boundingBox())!;
    const y = box.y + box.height / 4;
    await page.mouse.move(box.x - 5, y);
    await page.mouse.move(box.x + 20, y);
    const frame = first.locator(".card-hover-frame rect");
    // 時刻を固定し、実際に描かれた破線の両端が同じ距離を進むことを確認する。
    const sample = await frame.evaluate((rect) => {
      const animation = rect.getAnimations()[0]!;
      const duration = Number(animation.effect!.getTiming().duration);
      animation.currentTime = duration / 10;
      const line = rect as SVGRectElement;
      const marked = (distance: number) =>
        line.isPointInStroke(
          line.getPointAtLength((line.getTotalLength() * distance) / 4)
        );
      // 左辺の上から 25% を中心に、両側へ約 25% ずつ進む。反対側はまだ空く。
      const early = [3.6, 3.75, 3.9, 3.35, 0.15, 1.75].map(marked);
      animation.currentTime = duration / 2;
      const style = getComputedStyle(rect);
      const length = parseFloat(style.strokeDasharray);
      const start = -parseFloat(style.strokeDashoffset);
      return {
        duration,
        early,
        origin: start + length / 2,
        length,
        stroke: style.stroke,
        width: style.strokeWidth,
      };
    });
    expect(sample).toMatchObject({
      duration: 200,
      early: [true, true, true, false, false, false],
      stroke: "rgb(255, 255, 255)",
      width: "16px",
    });
    expect(sample.origin).toBeCloseTo(3.75, 1);
    expect(sample.length).toBeGreaterThan(0);
    expect(sample.length).toBeLessThan(4);
    await page.mouse.move(box.x + box.width - 10, box.y + box.height * 0.7);
    expect(
      await frame.evaluate((rect) => rect.getAnimations()[0]?.currentTime)
    ).toBe(100);
    const next = cards.nth(1);
    await page.mouse.move(box.x + box.width + 15, box.y + box.height * 0.7);
    await expect(frame).toHaveCount(0);
    const nextFrame = next.locator(".card-hover-frame");
    await expect(nextFrame).toBeVisible();
    expect(
      await nextFrame.evaluate(
        (el) =>
          -parseFloat(getComputedStyle(el).getPropertyValue("--dash-start"))
      )
    ).toBeCloseTo(3.3, 1);
    await page.mouse.move(0, 0);
    await expect(page.locator(".card-hover-frame")).toHaveCount(0);
    await first.hover();
    await expect(first.locator(".card-hover-frame")).toBeVisible();
  });

  test("動き低減時は完成した白枠を出し、キーボードには既存の輪を使う", async ({
    page,
  }) => {
    await setTheme(page, "light");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(CROWD_PATH);
    const card = page.locator("a.card").first();
    await card.hover();
    const frame = card.locator(".card-hover-frame rect");
    await expect(frame).toHaveCSS("stroke-dasharray", "none");
    expect(await frame.evaluate((el) => el.getAnimations().length)).toBe(0);
    await page.mouse.move(0, 0);
    await card.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(card).toBeFocused();
    await expect(card).toHaveCSS("outline-style", "solid");
    await expect(page.locator(".card-hover-frame")).toHaveCount(0);
  });

  test("タッチ操作、リンクのない作品と横長の関連作品は白枠の対象外", async ({
    page,
  }) => {
    await page.goto(CROWD_PATH);
    const card = page.locator("a.card").first();
    await card.dispatchEvent("pointerover", { pointerType: "touch" });
    await expect(page.locator(".card-hover-frame")).toHaveCount(0);
    await card.evaluate((el) => el.closest("ul")!.classList.add("grid-rail"));
    await card.hover();
    await expect(page.locator(".card-hover-frame")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await card.evaluate((el) => {
      el.closest("ul")!.classList.remove("grid-rail");
      const div = document.createElement("div");
      div.className = "card";
      div.append(...el.childNodes);
      el.replaceWith(div);
    });
    await page.locator("div.card").first().hover();
    await expect(page.locator(".card-hover-frame")).toHaveCount(0);
  });

  test("題と作者は作品の左下の札に常に出し、乗せると札が反転する", async ({
    page,
  }) => {
    // ADR 0067 決定 5。乗せたときだけ出す作り方をやめ、タッチ端末でも読めるようにした。
    await page.goto(CROWD_PATH);
    const card = page.locator("a.card").first();
    const caption = card.locator(".card-caption");

    // 乗せる前から見えていて、墨の地 (--bg #0b0b0c) に載る。
    await expect(caption).toBeVisible();
    await expect(caption).toContainText("E2E 群れ 01");
    await expect(caption).toHaveCSS("background-color", "rgb(11, 11, 12)");

    // 乗せると札が反転する (--fg #f2f2ee の地)。外すと戻る。
    await card.hover();
    await expect(caption).toHaveCSS("background-color", "rgb(242, 242, 238)");
    await page.mouse.move(0, 0);
    await expect(caption).toHaveCSS("background-color", "rgb(11, 11, 12)");
  });
});

test("見本帳の作品は左下の札と画像で一つのリンクになり、Tab は一度だけ止まる", async ({
  page,
}) => {
  await page.goto("/design#sketch-grid-h");
  const shelf = page.locator("#sketch-grid-specimen");
  await expect(shelf).toBeVisible({ timeout: 3000 });
  await expect(page.locator("#trial-grid-caption")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const cards = shelf.locator("a.card");
  const first = cards.first();
  const caption = first.locator(".card-caption");
  await expect(caption.locator(".card-author")).toContainText("@");
  await expect(first.locator("a,button")).toHaveCount(0);
  for (const width of [1240, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const gaps = await cards.evaluateAll((links) =>
      links.map((link) => {
        const image = link.querySelector(".thumb-box")!.getBoundingClientRect();
        const label = link
          .querySelector(".card-caption")!
          .getBoundingClientRect();
        return [
          label.left - image.left,
          image.bottom - label.bottom,
          Math.abs(image.width - image.height) < 1,
          label.right <= image.right,
        ];
      })
    );
    expect(gaps.length).toBeGreaterThan(1);
    for (const gap of gaps) expect(gap).toEqual([10, 10, true, true]);
  }
  const thumb = first.locator(".thumb");
  const filter = await thumb.evaluate((el) => getComputedStyle(el).filter);
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS("outline-style", "solid");
  await expect(caption).toHaveCSS("background-color", "rgb(242, 242, 238)");
  await expect(thumb).toHaveCSS("filter", filter);
});
