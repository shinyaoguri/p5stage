// 会場で光を合わせる物 (壁・箱・ディスプレイ) と、ステージの模型の行き来 (#1449)。長さは m。
import { project, seen, stateOf, type Optics, type Pixel } from "./calibrate";
import {
  arrangeable,
  panelsOf,
  seatFor,
  solidsOf,
  type Panel,
} from "./display-row";
import type { ProjectorDef, SolidDef, StageScene, Vec3 } from "./model";
import {
  cornersOf,
  standing,
  type Mark,
  type Piece,
  type Spot,
  type VenueFit,
} from "./venue-fit";
import { opticsOf } from "./venue-view";

export interface Thing {
  code: string;
  name: string;
  piece: Piece;
  /** 光から求めた置き場所。まだなら null。 */
  spot: Spot | null;
}
/** プロジェクタごと・物ごとの、角に合わせた画素。`cornersOf` と同じ並びで、まだの角は null。 */
export type Marks = Map<string, Map<string, (Pixel | null)[]>>;

const DEG = Math.PI / 180;
/** 1 回転ぶんを落として、-180° から 180° の間にする。 */
const turned = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const isDisplay = ({ kind }: SolidDef) => kind === "display";
const flat = (n = 0) => Math.abs(n) < 1e-9;

/** ディスプレイも、大きさと置き場所の分かっている板として合わせられる。 */
export function displayThings(panels: readonly Panel[]): Thing[] {
  return solidsOf(panels).map((s, i) => ({
    code: s.code,
    name: s.name,
    piece: {
      kind: "wall",
      width: panels[i]!.width,
      height: panels[i]!.height,
      base: s.pos[1] - panels[i]!.height / 2,
    },
    spot: { x: s.pos[0], z: s.pos[2], yaw: 0 },
  }));
}

/** 求めるための印の並び。`things` は {@link displayThings} の後に物を続けたもの。 */
export function marksFor(
  marks: Marks,
  projectors: readonly ProjectorDef[],
  things: readonly Thing[]
): Mark[] {
  return projectors.flatMap(({ code }, lamp) =>
    things.flatMap((thing, piece) =>
      (marks.get(code!)?.get(thing.code) ?? []).flatMap((px, corner) =>
        px ? [{ lamp, piece, corner, px }] : []
      )
    )
  );
}

/**
 * 求めた位置を、会場の座標に直す。前から場所の分かっている物があれば、それが動かないように全体を回して
 * ずらす。`things` の並びで先のものを優先する。場所の分かっている物がどれも照らされていなければ、
 * 位置の関係は決まらないので、重ならない右側へまとめて仮に置く。
 */
export function placedIn(
  { lamps, spots }: Pick<VenueFit, "lamps" | "spots">,
  things: readonly Thing[]
): Pick<VenueFit, "lamps" | "spots"> {
  const at = things.findIndex((thing, i) => thing.spot && spots[i]);
  const reach = ({ piece }: Thing) =>
    Math.hypot(piece.width, piece.kind === "box" ? piece.depth : 0) / 2;
  const right = Math.max(
    ...things.map((x) => (x.spot ? x.spot.x + reach(x) : -Infinity))
  );
  const left = Math.min(
    ...spots.map((spot, i) => (spot ? spot.x - reach(things[i]!) : Infinity))
  );
  const from = spots[at] ?? { x: left, z: 0, yaw: 0 };
  const to = things[at]?.spot ?? { x: right + 0.5, z: 0, yaw: 0 };
  if (!Number.isFinite(from.x) || !Number.isFinite(to.x))
    return { lamps, spots };
  const turn = to.yaw - from.yaw;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const move = (x: number, z: number) => {
    const [a, b] = [x - from.x, z - from.z];
    return { x: to.x + a * c + b * s, z: to.z - a * s + b * c };
  };
  return {
    lamps: lamps.map((o) => {
      if (!o) return null;
      const { x, z } = move(o.pos[0], o.pos[2]);
      return {
        ...o,
        pos: [x, o.pos[1], z],
        rot: [o.rot[0], turned(o.rot[1] + turn), o.rot[2]],
      };
    }),
    spots: spots.map(
      (spot) =>
        spot && { ...move(spot.x, spot.z), yaw: turned(spot.yaw + turn) }
    ),
  };
}

/** 求めた設定を持つプロジェクタ。仮の印は外れる。 */
export function solvedProjector(p: ProjectorDef, o: Optics): ProjectorDef {
  const rest = { ...p };
  delete rest.rough;
  const rot = o.rot.map((n) => n / DEG) as Vec3;
  const [pitch, yaw] = o.rot;
  return {
    ...rest,
    pos: o.pos,
    rot,
    // 向きを使わない前の形でも、同じ方を向くようにしておく。
    target: [
      o.pos[0] - Math.sin(yaw) * Math.cos(pitch) * 3,
      o.pos[1] + Math.sin(pitch) * 3,
      o.pos[2] - Math.cos(yaw) * Math.cos(pitch) * 3,
    ],
    throwRatio: o.throwRatio,
    shiftV: o.shiftV,
  };
}

/** まだ場所の決まっていない物は、重ならないよう右へ並べて仮に置く。 */
export function solidsWith(
  panels: readonly Panel[],
  things: readonly Thing[]
): SolidDef[] {
  const displays = panels.length ? solidsOf(panels) : [];
  let right = Math.max(
    0,
    ...displays.map((s) => s.pos[0] + s.params.w! / 2),
    ...things.map(({ spot, piece }) => (spot ? spot.x + piece.width / 2 : 0))
  );
  return [
    ...displays,
    ...things.map(({ code, name, piece, spot }): SolidDef => {
      const { width, height, base } = piece;
      const at = spot ?? { x: right + 0.5 + width / 2, z: 0, yaw: 0 };
      if (!spot) right = at.x + width / 2;
      return {
        code,
        name,
        kind: piece.kind === "box" ? "box" : "plane",
        params:
          piece.kind === "box"
            ? { w: width, h: height, d: piece.depth }
            : { w: width, h: height },
        pos: [at.x, base + height / 2, at.z],
        rot: [0, at.yaw / DEG, 0],
        room: false,
        floorTone: false,
      };
    }),
  ];
}

/** 床にまっすぐ立つ壁・箱と、一列に並べたディスプレイだけの模型か。 */
export const venueShaped = ({ solids, rooms, points, seat }: StageScene) =>
  solids.length > 0 &&
  !rooms?.length &&
  !points?.length &&
  solids.every(
    ({ kind, rot }) =>
      kind === "display" ||
      ((kind === "plane" || kind === "box") && flat(rot?.[0]) && flat(rot?.[2]))
  ) &&
  (!solids.some(isDisplay) ||
    arrangeable({ solids: solids.filter(isDisplay), projectors: [], seat }));

/** 保存した模型を、この画面で直せる形に読み戻す。 */
export function readVenue({ solids, projectors }: StageScene) {
  // 仮のプロジェクタしか無ければ、物の場所もまだ仮のもの。
  const fitted = projectors.some((p) => !p.rough);
  return {
    panels: panelsOf({ solids: solids.filter(isDisplay) }),
    things: solids
      .filter((s) => !isDisplay(s))
      .map((s): Thing => {
        const { w = 1, h = 1, d = 1 } = s.params;
        const size = { width: w, height: h, base: s.pos[1] - h / 2 };
        return {
          code: s.code,
          name: s.name,
          piece:
            s.kind === "box"
              ? { kind: "box", ...size, depth: d }
              : { kind: "wall", ...size },
          spot: fitted
            ? { x: s.pos[0], z: s.pos[2], yaw: (s.rot?.[1] ?? 0) * DEG }
            : null,
        };
      }),
  };
}

/** 保存した設定で映る、物の角の画素。画面の外と後ろの角は null。 */
export function aimedAt(p: ProjectorDef, thing: Thing): (Pixel | null)[] {
  const corners = cornersOf(thing.piece);
  if (!thing.spot) return corners.map(() => null);
  const optics = opticsOf(p);
  return corners.map((corner) => {
    const px = project(optics, standing(thing.spot!, corner));
    return px &&
      px[0] >= 0 &&
      px[1] >= 0 &&
      px[0] <= p.width &&
      px[1] <= p.height
      ? px
      : null;
  });
}

/** `cornersOf` の番号でつないだ、物の辺。 */
export const edgesOf = ({ kind }: Piece): [number, number][] => {
  const ring = (n: number): [number, number][] =>
    [0, 1, 2, 3].map((i) => [n + i, n + ((i + 1) % 4)]);
  return kind === "wall"
    ? ring(0)
    : [
        ...ring(0),
        ...ring(4),
        ...[0, 1, 2, 3].map((i): [number, number] => [i, i + 4]),
      ];
};

/** 辺の映る所。レンズの後ろへ続く辺は、前にある側だけにする。 */
export function litLine(o: Optics, a: Vec3, b: Vec3): [Pixel, Pixel] | null {
  const near = 0.05;
  const depth = (v: Vec3) => seen(stateOf(o), o, v).depth - near;
  const [c, d] = [depth(a), depth(b)];
  if (c <= 0 && d <= 0) return null;
  const cut = () => {
    const k = c / (c - d);
    return a.map((n, i) => n + (b[i]! - n) * k) as Vec3;
  };
  const p = project(o, c <= 0 ? cut() : a);
  const q = project(o, d <= 0 ? cut() : b);
  return p && q && [p, q];
}
/** 場所の決まった物の輪郭。 */
export const outlineOf = (thing: Thing): [Vec3, Vec3][] => {
  if (!thing.spot) return [];
  const at = cornersOf(thing.piece).map((c) => standing(thing.spot!, c));
  return edgesOf(thing.piece).map(([a, b]) => [at[a]!, at[b]!]);
};

/** 角の番号を教える略図。右上の手前から見た形を、縦横 1 の中に収める。 */
export function layoutOf(piece: Piece): Pixel[] {
  const eye: Optics = {
    pos: [2, 2.6, 6],
    rot: [-0.3, 0.32, 0],
    throwRatio: 1.5,
    shiftV: 0,
    width: 1,
    height: 1,
  };
  const box = piece.kind === "box";
  const size = Math.max(piece.width, piece.height, box ? piece.depth : 0);
  // 平たい物でも番号が重ならないようにする。
  const by = (n: number) => Math.max(n / size, 0.35);
  const corners = cornersOf({
    ...piece,
    base: 0,
    width: by(piece.width),
    height: by(piece.height),
    ...(box && { depth: by(piece.depth) }),
  });
  const at = box
    ? corners.map((c) => project(eye, c)!)
    : corners.map(([x, y]): Pixel => [x, -y]);
  const [xs, ys] = [0, 1].map((k) => at.map((p) => p[k]!)) as [
    number[],
    number[],
  ];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const wide = Math.max(Math.max(...xs) - left, Math.max(...ys) - top);
  return at.map(([x, y]) => [
    0.5 + (x - (left + Math.max(...xs)) / 2) / wide,
    0.5 + (y - (top + Math.max(...ys)) / 2) / wide,
  ]);
}
/** 箱の、奥の下の隅。正面の上から照らすと影になる。 */
export const hidden = ({ kind }: Piece, corner: number) =>
  kind === "box" && corner === 7;

/**
 * まだ合わせていない角の、始める所。合わせた角があれば、略図をそこへ重ねて残りの見当をつける。
 * 同じ向きのまま回して伸ばすだけなので、遠近は入らない。
 */
export function guessed(
  piece: Piece,
  set: readonly (Pixel | null)[],
  { width, height }: { width: number; height: number }
): Pixel[] {
  const span = height * 0.45;
  const start = layoutOf(piece).map(([x, y]): Pixel => [
    width / 2 + (x - 0.5) * span,
    height / 2 + (y - 0.5) * span,
  ]);
  const pairs = set.flatMap((px, i) => (px ? [[start[i]!, px] as const] : []));
  const inside = (n: number, most: number) => Math.min(Math.max(n, 0), most);
  if (!pairs.length) return start;
  const mean = (at: 0 | 1, k: 0 | 1) =>
    pairs.reduce((sum, p) => sum + p[at][k], 0) / pairs.length;
  const [from, to] = [
    [mean(0, 0), mean(0, 1)],
    [mean(1, 0), mean(1, 1)],
  ] as [Pixel, Pixel];
  let [re, im, sum] = [0, 0, 0];
  for (const [a, b] of pairs) {
    const [x, y] = [a[0] - from[0], a[1] - from[1]];
    const [u, v] = [b[0] - to[0], b[1] - to[1]];
    re += x * u + y * v;
    im += x * v - y * u;
    sum += x * x + y * y;
  }
  const [c, s] = sum ? [re / sum, im / sum] : [1, 0];
  return start.map(([x, y]) => [
    inside(to[0] + (x - from[0]) * c - (y - from[1]) * s, width),
    inside(to[1] + (x - from[0]) * s + (y - from[1]) * c, height),
  ]);
}

/** 物の全部が見える、手前の客席。 */
export function seatOf(solids: readonly SolidDef[]): Vec3 {
  const [x, y, z] = seatFor(solids);
  const front = Math.max(
    ...solids.map(
      ({ pos, params }) =>
        pos[2] + Math.hypot(params.w ?? 0, params.d ?? 0) / 2 + 1.5
    )
  );
  // ディスプレイだけの並びでは、今までの席を変えない。
  return solids.every(isDisplay) ? [x, y, z] : [x, y, Math.max(z, front)];
}
