/** 会場から作る画面で、実物のプロジェクタの光を物の角に合わせる (#1449)。 */
import type { Page } from "@playwright/test";

import {
  project,
  type Optics,
  type Pixel,
} from "../apps/web/src/lib/stages/calibrate";
import {
  cornersOf,
  standing,
  type Piece,
  type Spot,
} from "../apps/web/src/lib/stages/venue-fit";

/** 実物の側のプロジェクタ。画面には教えない。 */
export const real: Optics = {
  pos: [-0.4, 2.7, 5.4],
  rot: [-0.4, -0.12, 0.02],
  throwRatio: 1.25,
  shiftV: 0.05,
  width: 1920,
  height: 1080,
};
export const wall: Piece = { kind: "wall", width: 3.3, height: 1.4, base: 0 };
export const box: Piece = {
  kind: "box",
  width: 1.2,
  depth: 0.9,
  height: 1.2,
  base: 0,
};
export const boxAt: Spot = { x: 0.9, z: 1.5, yaw: 0.4 };
/** 実物の角を照らす画素。壁を原点に置く。 */
export const hit = (piece: Piece, corner: number) =>
  project(
    real,
    standing(
      piece === box ? boxAt : { x: 0, z: 0, yaw: 0 },
      cornersOf(piece)[corner]!
    )
  )!.map(Math.round) as Pixel;

/** 選んでいる角の、絵の上の画素。 */
export const markAt = (page: Page) =>
  page
    .locator("[data-picture] .now circle")
    .evaluate((c) => ["cx", "cy"].map((k) => Number(c.getAttribute(k))));

/** 引いて近くへ寄せ、残りを矢印キーで詰めてから、次の角へ進む。 */
export async function match(page: Page, corner: number, [x, y]: Pixel) {
  await page.locator(`[data-corner="${corner}"]`).click();
  const frame = (await page.locator("[data-picture] svg").boundingBox())!;
  const [a, b] = await markAt(page);
  const at = (px: number, py: number) =>
    [
      frame.x + (px / real.width) * frame.width,
      frame.y + (py / real.height) * frame.height,
    ] as const;
  await page.mouse.move(...at(a!, b!));
  await page.mouse.down();
  await page.mouse.move(...at(x, y));
  await page.mouse.up();
  for (const [k, less, more] of [
    [0, "ArrowLeft", "ArrowRight"],
    [1, "ArrowUp", "ArrowDown"],
  ] as const)
    for (let i = 0; i < 6; i++) {
      const off = [x, y][k]! - (await markAt(page))[k]!;
      if (Math.abs(off) < 0.6) break;
      await page.keyboard.press(off < 0 ? less : more);
    }
  await page.keyboard.press("Enter");
}
