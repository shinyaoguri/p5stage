/**
 * 一覧のカードのホバー再生 (UI 刷新 U-3 / ADR 0040)。
 *
 * 普段は静止画で、**マウスを乗せた 1 枚だけ**を別オリジンの実行 iframe で動かす。
 * ここで確かめるのは次のこと。
 *
 * 1. 乗せたカードが別オリジン (要件 5.1) の iframe で動き、音やカメラを委譲しない
 * 2. 撮ったときの見え方 (`thumbnail_layout`) の大きさで iframe を作り、canvas がサムネイルの枠に
 *    収まるように縮める (静止画と同じ見え方)
 * 3. 同時に動くのはページ全体で 1 枚。外れたら iframe ごと捨てる
 * 4. 中身が取れなければ静止画のまま戻る
 * 5. 動きを減らす設定では動かさない
 *
 * 見え方の記録そのもの (撮る → 送る → D1) は `thumbnail.spec.ts` が見る。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { hasSketchCanvas } from "./helpers";
import { sketchRunOrigin } from "./sketch-origins";

/** 種の作者 (e2e/seed.sql)。中身を持つ公開作品が 2 つある。 */
const AUTHOR_PAGE = "/@e2e-author";
/** 種の 200x200 の canvas を 800x600 の文書で撮ったことにしてある。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const ASSET_TITLE = "E2E アセットスケッチ";
/** R2 に中身を持たない群れ (e2e/seed.sql)。版の中身のエンドポイントが 404 を返す。 */
const CROWD_PAGE = "/@e2e-crowd";

/** 動かすまでの待ち (card-player.ts の HOVER_DELAY_MS) より十分長い間。 */
const LONGER_THAN_DELAY_MS = 1500;

function card(page: Page, title: string): Locator {
  return page.locator("a.card", { hasText: title });
}

/** ページの中の、カードを動かしている器。 */
function stages(page: Page): Locator {
  return page.locator(".card-stage");
}

/** どのカードにも乗っていない場所へマウスを逃がす。 */
async function moveAway(page: Page): Promise<void> {
  await page.mouse.move(1, 1);
}

test.describe("カードのホバー再生", () => {
  test("乗せたカードだけが別オリジンの iframe で動き、外れたら止まる", async ({
    page,
  }) => {
    await page.goto(AUTHOR_PAGE);
    const target = card(page, PUBLIC_TITLE);
    await expect(target).toHaveAttribute(
      "data-play-sketch",
      "E2EPublicSketch0"
    );
    // 乗せる前は静止画だけ。
    await expect(stages(page)).toHaveCount(0);

    await target.hover();

    await expect(target).toHaveAttribute("data-play", "playing");
    const frame = target.locator(".card-stage iframe");
    await expect(frame).toHaveCount(1);
    // 本体と別オリジンの、その作品だけの実行環境で動かす (要件 5.1 / #628)。
    await expect(frame).toHaveAttribute(
      "src",
      `${await sketchRunOrigin("E2EPublicSketch0")}/runner/`
    );
    // 音もカメラも委譲しない — 乗せただけで鳴らない・許可を求めない。
    await expect(frame).toHaveAttribute("allow", "");
    // 飾りとして置く (フォーカスも読み上げも受けない)。
    await expect(target.locator(".card-stage")).toHaveAttribute(
      "aria-hidden",
      "true"
    );
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);

    await moveAway(page);

    await expect(stages(page)).toHaveCount(0);
    await expect(target).not.toHaveAttribute("data-play", /.*/);
  });

  test("撮ったときの文書の大きさで動かし、canvas をサムネイルの枠に収める", async ({
    page,
  }) => {
    await page.goto(AUTHOR_PAGE);
    const target = card(page, PUBLIC_TITLE);
    await expect(target).toHaveAttribute(
      "data-play-layout",
      "800,600,0,0,200,200"
    );

    await target.hover();
    await expect(target).toHaveAttribute("data-play", "playing");

    const placed = await target.evaluate((element) => {
      const box = element.querySelector("[data-play-box]");
      const stage = element.querySelector<HTMLElement>(".card-stage");
      const iframe = stage?.querySelector("iframe");
      if (!box || !stage || !iframe) throw new Error("器がありません");
      const boxRect = box.getBoundingClientRect();
      const frameRect = iframe.getBoundingClientRect();
      return {
        // iframe が持つ文書の大きさ (縮める前)。windowWidth がこれになる。
        layoutWidth: iframe.clientWidth,
        layoutHeight: iframe.clientHeight,
        boxWidth: boxRect.width,
        boxHeight: boxRect.height,
        // 縮めた後に canvas (文書の左上 200x200) が占める幅。
        scaledCanvas: (frameRect.width / iframe.clientWidth) * 200,
        // canvas の中心と枠の中心のずれ。
        offsetX:
          frameRect.left +
          (frameRect.width / iframe.clientWidth) * 100 -
          (boxRect.left + boxRect.width / 2),
      };
    });

    expect(placed.layoutWidth).toBe(800);
    expect(placed.layoutHeight).toBe(600);
    // cover: 正方形の canvas は枠の幅いっぱいになり、中央が揃う。
    expect(placed.scaledCanvas).toBeCloseTo(placed.boxWidth, 0);
    expect(Math.abs(placed.offsetX)).toBeLessThan(1);
  });

  test("同時に動くのはページ全体で 1 枚", async ({ page }) => {
    await page.goto(AUTHOR_PAGE);
    const first = card(page, PUBLIC_TITLE);
    const second = card(page, ASSET_TITLE);

    await first.hover();
    await expect(first).toHaveAttribute("data-play", "playing");

    await second.hover();
    await expect(second).toHaveAttribute("data-play", /loading|playing/);

    await expect(stages(page)).toHaveCount(1);
    await expect(first).not.toHaveAttribute("data-play", /.*/);
    await expect(first.locator(".card-stage")).toHaveCount(0);
  });

  test("横切っただけのカードは動かさない", async ({ page }) => {
    await page.goto(AUTHOR_PAGE);
    const target = card(page, PUBLIC_TITLE);

    await target.hover();
    await moveAway(page);
    await page.waitForTimeout(LONGER_THAN_DELAY_MS);

    await expect(stages(page)).toHaveCount(0);
  });

  test("中身が取れなければ静止画のまま戻る", async ({ page }) => {
    await page.goto(CROWD_PAGE);
    const target = page.locator("a.card").first();
    await expect(target).toHaveAttribute("data-play-sketch", /^E2ECrowd/);

    const revision = page.waitForResponse((response) =>
      /\/api\/sketches\/E2ECrowd\d+\/revisions\//.test(response.url())
    );
    await target.hover();
    expect((await revision).status()).toBe(404);

    await expect(stages(page)).toHaveCount(0);
    await expect(target).not.toHaveAttribute("data-play", /.*/);
    // 静止画のカードのまま、リンクとして働く。
    await expect(target).toHaveAttribute("href", /^\/@e2e-crowd\//);
  });

  test("動きを減らす設定では動かさない", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(AUTHOR_PAGE);
    const target = card(page, PUBLIC_TITLE);
    await expect(target).toHaveAttribute(
      "data-play-sketch",
      "E2EPublicSketch0"
    );

    await target.hover();
    await page.waitForTimeout(LONGER_THAN_DELAY_MS);

    await expect(stages(page)).toHaveCount(0);
  });
});
