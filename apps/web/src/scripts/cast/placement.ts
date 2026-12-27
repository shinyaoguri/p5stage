/**
 * 投影面の上の四隅の動かし方 (#1398)。長さは m、面の中央が原点で、右と下へ数える。
 * どれも新しい四隅を返し、映せる形かは `MappingEditor` が確かめる。
 */

import { QUAD_CORNERS, type Point, type Quad } from "@p5stage/shared";

type Corner = (typeof QUAD_CORNERS)[number];

/** 数値の欄に出す形。`angle` は度で、右回りが正。四隅を崩した形でも、おおよその値を出す。 */
export interface Pose {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** これより小さくしない (m)。 */
const MIN_SIDE = 0.01;

const each = (quad: Quad, change: (point: Point) => Point): Quad => ({
  topLeft: change(quad.topLeft),
  topRight: change(quad.topRight),
  bottomRight: change(quad.bottomRight),
  bottomLeft: change(quad.bottomLeft),
});

const middle = (quad: Quad): Point => {
  const sum = (axis: "x" | "y") =>
    QUAD_CORNERS.reduce((total, corner) => total + quad[corner][axis], 0) / 4;
  return { x: sum("x"), y: sum("y") };
};

/** 上の辺の向き (ラジアン)。 */
const slope = ({ topLeft, topRight }: Quad): number =>
  Math.atan2(topRight.y - topLeft.y, topRight.x - topLeft.x);

const turn = ({ x, y }: Point, by: number): Point => ({
  x: x * Math.cos(by) - y * Math.sin(by),
  y: x * Math.sin(by) + y * Math.cos(by),
});

/** `pivot` を動かさずに、`angle` の向きの縦横へ伸ばす。 */
function stretched(
  quad: Quad,
  pivot: Point,
  angle: number,
  sx: number,
  sy: number
): Quad {
  return each(quad, (p) => {
    const flat = turn({ x: p.x - pivot.x, y: p.y - pivot.y }, -angle);
    const back = turn({ x: flat.x * sx, y: flat.y * sy }, angle);
    return { x: pivot.x + back.x, y: pivot.y + back.y };
  });
}

export function poseOf(quad: Quad): Pose {
  const angle = slope(quad);
  const flat = QUAD_CORNERS.map((corner) => turn(quad[corner], -angle));
  const span = (axis: "x" | "y") => {
    const values = flat.map((p) => p[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  return {
    ...middle(quad),
    width: span("x"),
    height: span("y"),
    angle: (angle * 180) / Math.PI,
  };
}

/** 数値で指定した所だけを変える。ほかの値と、崩した四隅の形は保つ。 */
export function posed(quad: Quad, change: Partial<Pose>): Quad {
  const now = poseOf(quad);
  const next = { ...now, ...change };
  const center = middle(quad);
  const angle = slope(quad);
  const side = (n: number) => Math.max(MIN_SIDE, n);
  const sized = stretched(
    quad,
    center,
    angle,
    side(next.width) / now.width,
    side(next.height) / now.height
  );
  const by = ((next.angle - now.angle) * Math.PI) / 180;
  return each(sized, (p) => {
    const rotated = turn({ x: p.x - center.x, y: p.y - center.y }, by);
    return { x: next.x + rotated.x, y: next.y + rotated.y };
  });
}

export const shifted = (quad: Quad, by: Point): Quad =>
  each(quad, ({ x, y }) => ({ x: x + by.x, y: y + by.y }));

/** 隅を引いて、向かいの隅を動かさずに、縦横比を保って大きさを変える。 */
export function scaled(quad: Quad, corner: Corner, to: Point): Quad {
  const at = QUAD_CORNERS.indexOf(corner);
  const pivot = quad[QUAD_CORNERS[(at + 2) % 4]!];
  const from = quad[corner];
  const [dx, dy] = [from.x - pivot.x, from.y - pivot.y];
  const long = dx * dx + dy * dy;
  // 対角線の向きに動いた分だけを見る。向かいの隅を越えて裏返さない。
  const ratio = Math.max(
    MIN_SIDE / Math.sqrt(long),
    ((to.x - pivot.x) * dx + (to.y - pivot.y) * dy) / long
  );
  return stretched(quad, pivot, 0, ratio, ratio);
}
