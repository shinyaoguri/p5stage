// 投影面に置いた作品から、出力ごとの見え方を計算する (ADR 1393)。位置は m、出力は左上を原点とする px。
import {
  invertHomography,
  quadHomography,
  rectQuad,
  type CastMapping,
  type CastPlacement,
  type Homography,
  type Matrix34,
  type OutputView,
  type Quad,
  type Rect,
  type Size,
  type VenueMesh,
} from "@p5stage/shared";
import { rowsOf } from "./align";
import type { Optics } from "./calibrate";
import { dot, sub } from "./locate";
import type { ProjectorDef, Vec3 } from "./model";

/** 投影面 1 つと、その上の座標。面の中央が原点で、表から見て右と下へ数える。 */
export interface VenueSurface {
  /** 三角形のまとまりの番号。 */
  part: number;
  center: Vec3;
  right: Vec3;
  down: Vec3;
  width: number;
  height: number;
}
/** 映像を送る先。ディスプレイは、その画面の投影面の識別子を持つ。 */
export type VenueOutput =
  { kind: "projector"; optics: Optics } | { kind: "display"; surface: string };
export interface Venue {
  mesh: VenueMesh;
  surfaces: Map<string, VenueSurface>;
  /** ステージの出力と同じ並び。 */
  outputs: VenueOutput[];
}

type Row = [number, number, number, number];
type Rows34 = [Row, Row, Row];

const flat = (rows: Rows34): Matrix34 => rows.flat();

/** 3 × 3 を左から掛ける。 */
function after(m: Homography, rows: Rows34): Rows34 {
  const line = (i: number) =>
    [0, 1, 2, 3].map(
      (k) =>
        m[i]! * rows[0][k]! + m[i + 1]! * rows[1][k]! + m[i + 2]! * rows[2][k]!
    ) as Row;
  return [line(0), line(3), line(6)];
}

/** 向きの成分と、原点を引いた定数項。 */
const along = (axis: Vec3, from: Vec3): Row => [...axis, -dot(axis, from)];
const combine = (a: Row, j: number, b: Row, k: number) =>
  a.map((n, i) => n * j + b[i]! * k) as Row;

/** 位置だけを持ち、狙う点で向きを決める前の形も読む。 */
export function opticsOf(p: ProjectorDef): Optics {
  const [x, y, z] = sub(p.target, p.pos);
  const rad = Math.PI / 180;
  return {
    pos: p.pos,
    rot: p.rot
      ? (p.rot.map((n) => n * rad) as Vec3)
      : [Math.atan2(y, Math.hypot(x, z)), Math.atan2(-x, -z), 0],
    width: p.width,
    height: p.height,
    throwRatio: p.throwRatio,
    shiftV: p.shiftV ?? 0,
  };
}

/** ステージの点を、プロジェクタの画素と奥行きへ写す。`calibrate.ts` の `project` と同じ式。 */
function projectorRows(o: Optics): { rows: Rows34; depth: Row } {
  const turn = rowsOf(o.rot);
  const axis = (k: 0 | 1 | 2) =>
    along(turn.map((row) => row[k]) as Vec3, o.pos);
  const focal = o.throwRatio * o.width;
  const depth = axis(2).map((n) => -n) as Row;
  return {
    rows: [
      combine(axis(0), focal, depth, o.width / 2),
      combine(axis(1), -focal, depth, (0.5 + o.shiftV) * o.height),
      depth,
    ],
    depth,
  };
}

/** ステージの点から、面の上の座標へ。 */
const onSurface = ({ center, right, down }: VenueSurface): Rows34 => [
  along(right, center),
  along(down, center),
  [0, 0, 0, 1],
];

/** 四隅を矩形へ写す。 */
function toRect(quad: Quad, { x, y, width, height }: Rect): Homography | null {
  const unit = quadHomography(quad);
  const back = unit && invertHomography(unit);
  if (!back) return null;
  // 逆行列の符号は決まらない。四隅の中で w が正になるようにそろえる。
  const { topLeft: a } = quad;
  const s = back[6] * a.x + back[7] * a.y + back[8] < 0 ? -1 : 1;
  const [a0, a1, a2, b0, b1, b2, c0, c1, c2] = back;
  return [
    s * (a0 * width + c0 * x),
    s * (a1 * width + c1 * x),
    s * (a2 * width + c2 * x),
    s * (b0 * height + c0 * y),
    s * (b1 * height + c1 * y),
    s * (b2 * height + c2 * y),
    s * c0,
    s * c1,
    s * c2,
  ];
}

/** 出力の全体を、補正の四隅へ写す。 */
function correcting(quad: Quad, { width, height }: Size): Homography | null {
  const m = quadHomography(quad);
  if (!m) return null;
  const [a, b, c, d, e, f, g, h, i] = m;
  return [
    a / width,
    b / height,
    c,
    d / width,
    e / height,
    f,
    g / width,
    h / height,
    i,
  ];
}

/** 投影面の全体に、作品の `source` を引き伸ばさずに合わせて置く。 */
export function placedWhole(
  surface: string,
  { width, height }: Size,
  source: Rect
): CastPlacement {
  const scale = Math.min(width / source.width, height / source.height);
  const [w, h] = [source.width * scale, source.height * scale];
  return {
    surface,
    source,
    area: rectQuad({ x: -w / 2, y: -h / 2, width: w, height: h }),
  };
}

/** `index` 番目の出力の見え方。配置を持たない設定なら null。 */
export function outputView(
  { surfaces, outputs }: Venue,
  { placements, outputs: mapped }: CastMapping,
  index: number
): OutputView | null {
  const target = outputs[index];
  const output = mapped[index];
  if (!placements || !target || !output) return null;
  const screen =
    target.kind === "display" ? surfaces.get(target.surface) : undefined;
  let rows: Rows34;
  let depth: Row = [0, 0, 0, 1];
  if (target.kind === "projector")
    ({ rows, depth } = projectorRows(target.optics));
  else {
    if (!screen) return null;
    const { width, height } = output.size;
    const [x, y, w] = onSurface(screen);
    rows = [
      combine(x, width / screen.width, w, width / 2),
      combine(y, height / screen.height, w, height / 2),
      w,
    ];
  }
  const correct =
    output.correction && correcting(output.correction, output.size);
  if (correct) rows = after(correct, rows);
  // ディスプレイの画面は自分で映るので、プロジェクタからは映さない。
  const screens = new Set(
    outputs.flatMap((o) => (o.kind === "display" ? [o.surface] : []))
  );
  const draws = placements.flatMap(({ surface, source, area }) => {
    const face = surfaces.get(surface);
    const place = toRect(area, source);
    if (!face || !place) return [];
    if (screen ? face !== screen : screens.has(surface)) return [];
    return [
      { part: face.part, place: flat(after(place, onSurface(face))), source },
    ];
  });
  return {
    matrix: flat(rows),
    depth,
    alone: screen ? screen.part : null,
    draws,
  };
}
