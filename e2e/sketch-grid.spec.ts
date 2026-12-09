/**
 * 作品の一覧の並び (#417 / ADR 0064 追記「一覧」)。
 *
 * 確かめるのは 3 つ。大きさを選ぶと列の数が変わり、再読み込みしても端末に覚えた値で
 * 並ぶこと。交点の十字が、並んだ位置から数えた交点の数だけ打たれること (列の数は幅で
 * 変わる。最後の行が欠けた所は作品がある境目だけ)。ポインタを乗せると題が重なること。
 *
 * 見るのは群れの作者 (`e2e-crowd` — e2e/seed.sql) のページ。公開作品をちょうど 30 件持ち、
 * 並行する spec が件数を動かさない (paging.spec.ts と同じ理由)。
 */

import { expect, test, type Page } from "@playwright/test";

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

/** 十字の数 (`M` で始まる閉じた形の数)。 */
async function crossCount(page: Page): Promise<number> {
  const d = (await page.locator(".grid-crosses-mark").getAttribute("d")) ?? "";
  return d.split("M").length - 1;
}

/** `count` 枚を `columns` 列で並べたときの、4 枚が接する交点の数。 */
function expectedCrosses(count: number, columns: number): number {
  const fullRows = Math.floor(count / columns);
  const rest = count % columns;
  const inner = (columns - 1) * Math.max(fullRows - 1, 0);
  return inner + (fullRows > 0 && rest > 1 ? rest - 1 : 0);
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

  test("十字は並んだ位置から数えた交点の数だけ打つ", async ({ page }) => {
    await page.goto(CROWD_PATH);
    await expect(items(page).first()).toBeVisible();

    // 1 ページ目が画面に収まると無限スクロールで続きが足されるので、件数はその時の数を使う。
    const mismatch = async (): Promise<string | null> => {
      const count = await items(page).count();
      const columns = await columnCount(page);
      const crosses = await crossCount(page);
      const expected = expectedCrosses(count, columns);
      return crosses === expected
        ? null
        : `${count} 件 ${columns} 列: ${crosses} (期待 ${expected})`;
    };

    for (const size of ["小", "大", "極小"]) {
      await page
        .getByRole("group", { name: "作品の大きさ" })
        .getByRole("button", { name: size, exact: true })
        .click();
      await expect.poll(mismatch).toBeNull();
      expect(await crossCount(page)).toBeGreaterThan(0);
    }

    // 幅を変えると列の数が変わり、十字も打ち直される。小なら狭い画面で 2 列 (ADR 0064 追記)。
    await page
      .getByRole("group", { name: "作品の大きさ" })
      .getByRole("button", { name: "小", exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => columnCount(page)).toBe(2);
    await expect.poll(mismatch).toBeNull();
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
