// 投影面に置いた作品から、出力ごとの見え方を計算する (ADR 1393)。位置は m、出力は左上を原点とする px。
import {
  edgeRamps,
  invertHomography,
  quadHomography,
  rectQuad,
  type CastMapping,
  type CastPlacement,
  type CastThrow,
  type Edges,
  type Homography,
  type Matrix34,
  type OutputView,
  type Point,
  type Quad,
  type Rect,
  type Size,
  type VenueMesh,
  type ViewDraw,
  type ViewShare,
} from "@p5stage/shared";
import { rowsOf } from "./align";
import type { Optics } from "./calibrate";
import { cross, dot, sub } from "./locate";
import type { ProjectorDef, Vec3 } from "./model";

/** 投影面 1 つと、その上の座標。面の中央が原点で、表から見て右と下へ数える。 */
export interface VenueSurface {
  /** 三角形のまとまりの番号。 */
  part: number;
  /** 面のある立体と、その中での面の印。面が 1 つの立体では空。 */
  solid: { code: string; name: string };
  key: string;
  center: Vec3;
  right: Vec3;
  down: Vec3;
  width: number;
  height: number;
}
/**
 * 映像を送る先。ディスプレイは、その画面の投影面の識別子を持つ。`flat` は、平らな面に重ねて並べた
 * プロジェクタで、つながった 1 枚の面 (`surface`) のうち自分の絵が当たる所 (`lit`) を持つ (#1493)。
 */
export type VenueOutput =
  | { kind: "projector"; optics: Optics }
  | { kind: "display"; surface: string }
  | { kind: "flat"; surface: string; lit: VenueSurface };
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

/** 面の上の四隅の辺からの近さを、ステージの点から求める係数。 */
function fadeOn(face: VenueSurface, area: Quad, fade: Edges): number[] {
  const [x, y, w] = onSurface(face);
  return edgeRamps(area, fade).flatMap(([a, b, c]) =>
    combine(combine(x, a, y, b), 1, w, c)
  );
}

/** 面に置いた作品を描く指示。隠したものと、模型に無い面のものは除く。 */
const drawsOf = (
  surfaces: Venue["surfaces"],
  placements: readonly CastPlacement[]
): ViewDraw[] =>
  placements.flatMap(({ surface, source, area, hidden, fade }) => {
    const face = hidden ? undefined : surfaces.get(surface);
    const place = toRect(area, source);
    return face && place
      ? [
          {
            part: face.part,
            place: flat(after(place, onSurface(face))),
            source,
            ...(fade && { fade: fadeOn(face, area, fade) }),
          },
        ]
      : [];
  });

/** 面を正面から、`size` の画素いっぱいに見る行列。 */
function frontRows(face: VenueSurface, { width, height }: Size): Rows34 {
  const [x, y, w] = onSurface(face);
  return [
    combine(x, width / face.width, w, width / 2),
    combine(y, height / face.height, w, height / 2),
    w,
  ];
}

/** 編集の絵: 好きな位置から会場を見回す。ディスプレイの画面に置いたものも一緒に出す。 */
export function roamView(
  { surfaces }: Venue,
  placements: readonly CastPlacement[],
  camera: Optics
): OutputView {
  const { rows, depth } = projectorRows(camera);
  return {
    matrix: flat(rows),
    depth,
    alone: null,
    draws: drawsOf(surfaces, placements),
    shade: true,
  };
}

/** 編集の絵: 面 1 つを正面から見る。 */
export function frontView(
  { surfaces }: Venue,
  placements: readonly CastPlacement[],
  surface: string,
  size: Size
): OutputView | null {
  const face = surfaces.get(surface);
  return face
    ? {
        matrix: flat(frontRows(face, size)),
        depth: [0, 0, 0, 1],
        alone: face.part,
        draws: drawsOf(
          surfaces,
          placements.filter((placement) => placement.surface === surface)
        ),
        shade: true,
      }
    : null;
}

/** 平らな面のプロジェクタの光が出てくる、面からの離れ (m)。置き場所は測らないので、面のすぐ前とみなす。 */
const FLAT_FROM = 0.1;

/**
 * 出力の画素への行列 (現場の補正の前) と、奥行き。ディスプレイと平らな面のプロジェクタは、面を正面から見る。
 * `alone` は、その面だけに映るときの面の番号。`from` は、光をほかと分け合う機器の位置。
 */
function aimed(
  surfaces: Venue["surfaces"],
  target: VenueOutput,
  size: Size
): {
  rows: Rows34;
  depth: Row;
  alone: number | null;
  from: Vec3 | null;
} | null {
  if (target.kind === "projector")
    return {
      ...projectorRows(target.optics),
      alone: null,
      from: target.optics.pos,
    };
  if (target.kind === "flat") {
    const { lit } = target;
    const back = cross(lit.right, lit.down);
    const from = lit.center.map((n, i) => n - back[i]! * FLAT_FROM) as Vec3;
    return {
      rows: frontRows(lit, size),
      depth: along(back, from),
      alone: lit.part,
      from,
    };
  }
  const screen = surfaces.get(target.surface);
  return screen
    ? {
        rows: frontRows(screen, size),
        depth: [0, 0, 0, 1],
        alone: screen.part,
        from: null,
      }
    : null;
}

/** `index` 番目の出力の絵を当てる機器。 */
export function throwOf(
  { surfaces, outputs }: Venue,
  index: number,
  size: Size
): CastThrow | null {
  const target = outputs[index];
  const aim = target && aimed(surfaces, target, size);
  return target && aim
    ? {
        matrix: [
          ...aim.rows[0].map((n) => n / size.width),
          ...aim.rows[1].map((n) => n / size.height),
          ...aim.rows[2],
        ],
        depth: aim.depth,
        from: aim.from,
        part: aim.from ? null : aim.alone,
      }
    : null;
}

/** 重なりの受け持ちを決める材料。機器が 1 台なら要らない。 */
function shareOf(
  venue: Venue,
  { blend, outputs }: CastMapping,
  index: number
): ViewShare | undefined {
  if (!blend) return undefined;
  /** 光を分け合う相手か。平らな面のプロジェクタは、同じ面に並べたものとだけ分ける。 */
  const wallOf = (at: number) => {
    const target = venue.outputs[at];
    return target?.kind === "flat" ? target.surface : null;
  };
  const lamps = outputs.flatMap(({ size, off = [] }, at) => {
    if (wallOf(at) !== wallOf(index)) return [];
    const thrown = throwOf(venue, at, size);
    const parts = off.flatMap((code) => venue.surfaces.get(code)?.part ?? []);
    return thrown ? [{ at, thrown, parts }] : [];
  });
  if (lamps.filter(({ thrown }) => thrown.from).length < 2) return undefined;
  return {
    self: lamps.findIndex(({ at }) => at === index),
    width: blend.width,
    throws: lamps.map(({ thrown }) => thrown),
    off: lamps.map(({ parts }) => parts),
  };
}

/** `index` 番目の出力の見え方。配置を持たない設定なら null。 */
export function outputView(
  venue: Venue,
  mapping: CastMapping,
  index: number
): OutputView | null {
  const { surfaces, outputs } = venue;
  const { placements, outputs: mapped } = mapping;
  const target = outputs[index];
  const output = mapped[index];
  if (!placements || !target || !output) return null;
  const aim = aimed(surfaces, target, output.size);
  if (!aim) return null;
  const { depth, alone, from } = aim;
  let { rows } = aim;
  const correct =
    output.correction && correcting(output.correction, output.size);
  if (correct) rows = after(correct, rows);
  // ディスプレイの画面と、平らな面のプロジェクタが映す面には、ほかの機器からは映さない。
  const screens = new Set(
    outputs.flatMap((o) => (o.kind === "projector" ? [] : [o.surface]))
  );
  const draws = drawsOf(
    surfaces,
    placements.filter(
      ({ surface }) =>
        (target.kind === "projector"
          ? !screens.has(surface)
          : surface === target.surface) &&
        (target.kind === "display" || !output.off?.includes(surface))
    )
  );
  const share = from ? shareOf(venue, mapping, index) : undefined;
  return {
    matrix: flat(rows),
    depth,
    alone,
    draws,
    ...(share && { share }),
  };
}

/** 面の上の点の、ステージでの位置。 */
export const atSurface = (
  { center, right, down }: VenueSurface,
  { x, y }: Point
): Vec3 => center.map((n, i) => n + right[i]! * x + down[i]! * y) as Vec3;

/** 面の上の座標から、`camera` の画素への変換。 */
export function seenOn(
  { center, right, down }: VenueSurface,
  camera: Optics
): Homography {
  const [x, y, w] = projectorRows(camera).rows;
  const line = ([a, b, c, d]: Row): Vec3 => [
    dot([a, b, c], right),
    dot([a, b, c], down),
    dot([a, b, c], center) + d,
  ];
  return [...line(x), ...line(y), ...line(w)];
}

/** 画素の先にある、いちばん手前の表の面。無ければ null。 */
export function pick(
  { mesh, surfaces }: Venue,
  camera: Optics,
  [px, py]: readonly [number, number]
): string | null {
  const turn = rowsOf(camera.rot);
  const focal = camera.throwRatio * camera.width;
  const local: Vec3 = [
    (px - camera.width / 2) / focal,
    ((0.5 + camera.shiftV) * camera.height - py) / focal,
    -1,
  ];
  const ray = turn.map((row) => dot(row, local)) as Vec3;
  const { points } = mesh;
  const at = (i: number): Vec3 => [
    points[i * 3]!,
    points[i * 3 + 1]!,
    points[i * 3 + 2]!,
  ];
  let found: string | null = null;
  let nearest = Infinity;
  for (const [code, { part }] of surfaces) {
    const { start, count } = mesh.parts[part]!;
    for (let i = start; i < start + count; i += 3) {
      const a = at(i);
      const [u, v] = [sub(at(i + 1), a), sub(at(i + 2), a)];
      const normal = cross(u, v);
      const facing = -dot(ray, normal);
      // 裏を向いた面は、絵でも抜いてある。
      if (facing <= 0) continue;
      const from = sub(camera.pos, a);
      const far = dot(from, normal) / facing;
      if (far <= 0 || far >= nearest) continue;
      const side = cross(from, ray);
      const [s, t] = [dot(v, side) / facing, -dot(u, side) / facing];
      if (s < 0 || t < 0 || s + t > 1) continue;
      nearest = far;
      found = code;
    }
  }
  return found;
}

/** 会場を見回す目。`yaw`・`pitch` は中心から見た目の向き (ラジアン)、`far` は中心からの距離 (m)。 */
export interface Orbit {
  center: Vec3;
  yaw: number;
  pitch: number;
  far: number;
}
/** 会場の全体が収まる、客席のほうからの目。 */
export function orbitFrom({ mesh }: Venue, seat: Vec3): Orbit {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  mesh.points.forEach((n, i) => {
    const k = i % 3;
    low[k] = Math.min(low[k]!, n);
    high[k] = Math.max(high[k]!, n);
  });
  const center = low.map((n, i) => (n + high[i]!) / 2) as Vec3;
  const [x, , z] = sub(seat, center);
  return {
    center,
    yaw: Math.hypot(x, z) < 0.01 ? 0 : Math.atan2(x, z),
    pitch: 0.25,
    far: Math.max(0.5, Math.hypot(...sub(high, low)) * 1.12),
  };
}
export function orbitOptics(
  { center, yaw, pitch, far }: Orbit,
  { width, height }: Size
): Optics {
  const [flat, up] = [Math.cos(pitch) * far, Math.sin(pitch) * far];
  return {
    pos: [
      center[0] + Math.sin(yaw) * flat,
      center[1] + up,
      center[2] + Math.cos(yaw) * flat,
    ],
    rot: [-pitch, yaw, 0],
    width,
    height,
    throwRatio: 1,
    shiftV: 0,
  };
}
