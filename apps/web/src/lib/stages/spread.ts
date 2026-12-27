/**
 * 決めた視点から、複数の投影面へ 1 枚の絵をまとめて配る (#1400 / ADR 0151 決定 5)。
 *
 * 視点の絵の中に置いた四角形へ作品を当て、面ごとに、そこに見える作品の範囲と、面の上の四隅を求める。
 * 視点から見た面は射影変換で写るので、四隅を合わせれば、面の中もつながる。
 */

import {
  QUAD_CORNERS,
  invertHomography,
  parseCastPlacement,
  type CastPlacement,
  type Homography,
  type Point,
  type Quad,
  type Rect,
  type Size,
} from "@p5stage/shared";

import type { Optics } from "./calibrate";
import { dot, sub } from "./locate";
import type { Vec3 } from "./model";
import { pick, seenOn, type Venue, type VenueSurface } from "./venue-view";

/** 作品の座標 (同次)。`w` は視点からの奥行き。 */
type Seen = [x: number, y: number, w: number];

/** これより手前は、視点の後ろとみなす (m)。 */
const NEAR = 0.05;
/** 四隅が視点の後ろへ回る面を、分けて置くときの深さ。1 面を 8 枚までに分ける。 */
const SPLITS = 3;

const apply = (m: Homography, { x, y }: Point): Seen => [
  m[0] * x + m[1] * y + m[2],
  m[3] * x + m[4] * y + m[5],
  m[6] * x + m[7] * y + m[8],
];

/** `inside` が 0 以上の側だけを残す。 */
function clip(shape: Seen[], inside: (p: Seen) => number): Seen[] {
  return shape.flatMap((a, i) => {
    const b = shape[(i + 1) % shape.length]!;
    const [p, q] = [inside(a), inside(b)];
    const kept: Seen[] = p >= 0 ? [a] : [];
    if (p >= 0 !== q >= 0) {
      const k = p / (p - q);
      kept.push(a.map((n, j) => n + (b[j]! - n) * k) as Seen);
    }
    return kept;
  });
}

const within = (shapes: Seen[][], { x, y, width, height }: Rect): Seen[][] =>
  shapes
    .map((shape) =>
      [
        ([px, , w]: Seen) => px - x * w,
        ([px, , w]: Seen) => (x + width) * w - px,
        ([, py, w]: Seen) => py - y * w,
        ([, py, w]: Seen) => (y + height) * w - py,
      ].reduce(clip, shape)
    )
    .filter((shape) => shape.length > 2);

/** 図形を囲む、整数の範囲。1 px に満たない面は null。 */
function around(shapes: Seen[][], { width, height }: Size): Rect | null {
  const points = shapes.flat();
  if (points.length === 0) return null;
  const xs = points.map(([x, , w]) => x / w);
  const ys = points.map(([, y, w]) => y / w);
  // 端数の誤差で 1 px 広げない。
  const low = (n: number[]) => Math.max(0, Math.floor(Math.min(...n) + 1e-6));
  const high = (n: number[], edge: number) =>
    Math.min(edge, Math.ceil(Math.max(...n) - 1e-6));
  const [x, y] = [low(xs), low(ys)];
  const [w, h] = [high(xs, width) - x, high(ys, height) - y];
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}

/** 作品の範囲の四隅を、面の上へ写す。視点の後ろへ回れば null。 */
function placed(
  toSurface: Homography,
  toArt: Homography,
  { x, y, width, height }: Rect
): Quad | null {
  const corners: Quad = {
    topLeft: { x, y },
    topRight: { x: x + width, y },
    bottomRight: { x: x + width, y: y + height },
    bottomLeft: { x, y: y + height },
  };
  const points = QUAD_CORNERS.map((corner) => {
    const [px, py, w] = apply(toSurface, corners[corner]);
    return { x: px / w, y: py / w };
  });
  if (!points.every((at) => apply(toArt, at)[2] >= NEAR)) return null;
  return Object.fromEntries(
    QUAD_CORNERS.map((corner, i) => [corner, points[i]])
  ) as unknown as Quad;
}

/** 面の表が、視点を向いているか。 */
function faces({ center, right, down }: VenueSurface, eye: Vec3): boolean {
  const [a, b, c] = right;
  const [d, e, f] = down;
  const back: Vec3 = [b * f - c * e, c * d - a * f, a * e - b * d];
  return dot(back, sub(eye, center)) < 0;
}

/**
 * `camera` の画素で置いた四角形 `frame` に作品の全体を当てたときの、面ごとの配置。
 * 四角形に入らない面と、裏を向いた面には置かない。
 */
export function spread(
  { mesh, surfaces }: Venue,
  camera: Optics,
  canvas: Size,
  frame: Rect,
  codes: Iterable<string>
): CastPlacement[] {
  const found: CastPlacement[] = [];
  for (const code of codes) {
    const face = surfaces.get(code);
    if (face === undefined || !faces(face, camera.pos)) continue;
    const seen = seenOn(face, camera);
    const [sx, sy] = [canvas.width / frame.width, canvas.height / frame.height];
    const [a, b, c, d, e, f, g, h, k] = seen;
    const toArt: Homography = [
      (a - frame.x * g) * sx,
      (b - frame.x * h) * sx,
      (c - frame.x * k) * sx,
      (d - frame.y * g) * sy,
      (e - frame.y * h) * sy,
      (f - frame.y * k) * sy,
      g,
      h,
      k,
    ];
    const toSurface = invertHomography(toArt);
    if (toSurface === null) continue;

    const { start, count } = mesh.parts[face.part]!;
    const triangles: Seen[][] = [];
    for (let i = start; i < start + count; i += 3)
      triangles.push(
        [i, i + 1, i + 2].map((k) => {
          const from = sub(
            mesh.points.slice(k * 3, k * 3 + 3) as unknown as Vec3,
            face.center
          );
          return apply(toArt, {
            x: dot(from, face.right),
            y: dot(from, face.down),
          });
        })
      );
    const shown = triangles.map((shape) => clip(shape, ([, , w]) => w - NEAR));

    const place = (region: Rect, depth: number): void => {
      const shapes = within(shown, region);
      const source = around(shapes, canvas);
      if (source === null) return;
      const area = placed(toSurface, toArt, source);
      const placement =
        area && parseCastPlacement({ surface: code, source, area }, canvas);
      if (placement !== null) {
        found.push(placement);
        return;
      }
      // 斜めの面では、見える所を囲む四角の隅だけが視点の後ろへ回る。半分に分けると、囲みが詰まる。
      if (depth === 0) return;
      const { x, y, width, height } = source;
      const wide = width >= height;
      const half = Math.floor((wide ? width : height) / 2);
      if (half === 0) return;
      place(
        wide ? { x, y, width: half, height } : { x, y, width, height: half },
        depth - 1
      );
      place(
        wide
          ? { x: x + half, y, width: width - half, height }
          : { x, y: y + half, width, height: height - half },
        depth - 1
      );
    };
    place({ x: 0, y: 0, ...canvas }, SPLITS);
  }
  return found;
}

/** 四角形の中に見えている投影面。格子の点で調べる。 */
export function seenIn(venue: Venue, camera: Optics, frame: Rect): Set<string> {
  const [across, tall] = [32, 18];
  const codes = new Set<string>();
  for (let i = 0; i < across; i += 1)
    for (let j = 0; j < tall; j += 1) {
      const code = pick(venue, camera, [
        frame.x + ((i + 0.5) / across) * frame.width,
        frame.y + ((j + 0.5) / tall) * frame.height,
      ]);
      if (code !== null) codes.add(code);
    }
  return codes;
}
