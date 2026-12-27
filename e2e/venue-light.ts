/** 会場から作る画面で、実物のプロジェクタの光を物の角に合わせる (#1449)。 */
import { expect, type Page } from "@playwright/test";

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

/** 教室の机。板 2 枚を直角 (少し開いている) に立て、その前に箱を置く (#1480)。 */
const deskLamp: Optics = {
  ...real,
  pos: [0.35, 1.9, 2.3],
  rot: [-0.5, 0.14, 0.02],
  throwRatio: 1.35,
  shiftV: 0.1,
};
export const boards: Piece = {
  kind: "corner",
  width: 0.7,
  depth: 0.6,
  height: 0.45,
  base: 0.7,
  open: 0.035,
};
export const parcel: Piece = {
  kind: "box",
  width: 0.26,
  depth: 0.16,
  height: 0.18,
  base: 0.7,
};
/** 3 台で囲んだ箱 (#1491)。台ごとに、違う側の角が見える。 */
const cube: Piece = {
  kind: "box",
  width: 1.4,
  depth: 1.4,
  height: 1.4,
  base: 0,
};
export const ring = [
  [0, 1, 2, 3, 4, 5, 6],
  [0, 1, 2, 4, 5, 6, 7],
  [0, 1, 3, 4, 5, 6, 7],
].map((corners, i) => {
  const turn = (i * 2 * Math.PI) / 3 + 0.35;
  const lamp: Optics = {
    ...real,
    pos: [Math.sin(turn) * 5, 2.4, Math.cos(turn) * 5],
    rot: [-Math.atan2(1.7, 5), turn, 0],
    throwRatio: 1.3,
    shiftV: 0,
  };
  return corners.map(
    (n) =>
      [n, project(lamp, cornersOf(cube)[n]!)!.map(Math.round) as Pixel] as const
  );
});

export const deskHit = (piece: Piece, corner: number) =>
  project(
    deskLamp,
    standing(
      piece === parcel
        ? { x: 0.02, z: 0.5, yaw: 0.3 }
        : { x: 0, z: 0, yaw: -Math.PI / 4 },
      cornersOf(piece)[corner]!
    )
  )!.map(Math.round) as Pixel;

/** 天井から、壁と床の境を見下ろす (#1492)。角の無い所はテープの目印。前に測らない箱を置く。 */
const ceiling: Optics = {
  ...real,
  pos: [0.4, 2.8, 4.8],
  rot: [-0.51, 0.08, 0.01],
  throwRatio: 1.05,
};
export const ground: Piece = {
  kind: "floor",
  width: 2.4,
  height: 1.5,
  depth: 1.6,
  base: 0,
};
export const crate: Piece = {
  kind: "box",
  width: 0.5,
  depth: 0.4,
  height: 0.6,
  base: 0,
};
export const groundHit = (piece: Piece, corner: number) =>
  project(
    ceiling,
    standing(
      piece === crate ? { x: 0.3, z: 0.8, yaw: 0.35 } : { x: 0, z: 0, yaw: 0 },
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
  // 位置が求まると、まだ合わせていない角の番号が動く。落ち着いてから引く。
  await expect(page.locator("[data-result]")).not.toHaveAttribute("data-busy");
  await page.locator(`[data-corner="${corner}"]`).click();
  // 疑わしい角を探した答えは、位置が求まった後に届いて絵を描き直す。その間は `boundingBox` が null になるので、
  // 絵を探すのと測るのを、ページの中で一度に済ませる。
  const frame = await page.locator("[data-picture]").evaluate((picture) => {
    const { x, y, width, height } = picture
      .querySelector("svg")!
      .getBoundingClientRect();
    return { x, y, width, height };
  });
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
