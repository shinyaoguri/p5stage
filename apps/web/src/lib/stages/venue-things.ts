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
  facing,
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

/** 置き場所の点から、物の端までのおおよその離れ。直角の 2 面の点は、合わせ目にある。 */
const reach = ({ piece }: Pick<Thing, "piece">) =>
  piece.kind === "corner"
    ? Math.max(piece.width, piece.depth)
    : piece.kind === "floor"
      ? Math.hypot(piece.width / 2, piece.depth)
      : Math.hypot(piece.width, piece.kind === "box" ? piece.depth : 0) / 2;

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
  const half = (thing: Thing) =>
    thing.piece.kind === "corner" ? reach(thing) : thing.piece.width / 2;
  let right = Math.max(
    0,
    ...displays.map((s) => s.pos[0] + s.params.w! / 2),
    ...things.map((thing) => (thing.spot ? thing.spot.x + half(thing) : 0))
  );
  return [
    ...displays,
    ...things.flatMap((thing): SolidDef | SolidDef[] => {
      const { code, name, piece, spot } = thing;
      const { width, height, base } = piece;
      const at = spot ?? {
        x: right + 0.5 + half(thing),
        z: 0,
        yaw: facing(piece),
      };
      if (!spot) right = at.x + half(thing);
      if (piece.kind === "floor") return wallAndFloor(thing, at);
      if (piece.kind === "corner")
        return foldsOf(thing, at, onDesk(things, base));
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

/** 同じ高さの面に乗っている箱の角。 */
const onDesk = (things: readonly Thing[], base: number) =>
  things.flatMap((o) =>
    o.spot && o.piece.kind === "box" && o.piece.base === base
      ? cornersOf(o.piece).map((c) => standing(o.spot!, c))
      : []
  );
/** 直角の 2 面が乗っている面の、幅と奥行き。`on` の下まで広げる。 */
function deskOf(
  piece: Extract<Piece, { kind: "corner" }>,
  at: Spot,
  on: readonly Vec3[]
) {
  const [c, s] = [Math.cos(at.yaw), Math.sin(at.yaw)];
  const far = on.map(([x, , z]) => {
    const [a, b] = [x - at.x, z - at.z];
    return [a * c - b * s, a * s + b * c] as const;
  });
  return {
    wide: Math.max(piece.width, ...far.map(([a]) => a)),
    deep: Math.max(piece.depth, ...far.map(([, b]) => b)),
  };
}
/** 置き場所から見た真ん中と向きで、板を作る。 */
const boards =
  (code: string, name: string, at: Spot) =>
  (
    mark: string,
    params: { w: number; h: number },
    middle: Vec3,
    rot: Vec3
  ): SolidDef => ({
    code: code + mark,
    name,
    kind: "plane",
    params,
    pos: standing(at, middle),
    rot: rot.map((n) => n / DEG) as Vec3,
    room: false,
    floorTone: false,
  });
/** 同じ大きさの板が、同じ所にあるか。 */
const sameBoard = (a: SolidDef, b: SolidDef) => {
  const of = ({ pos, rot, params }: SolidDef) => [
    ...pos,
    ...(rot ?? [0, 0, 0]),
    params.w!,
    params.h!,
  ];
  return of(a).every((n, i) => Math.abs(n - of(b)[i]!) < 1e-6);
};
/** 壁と床の識別子の末尾。 */
const FLOOR = /^(WF\d+)([WF])$/;
/** 壁と床を、2 枚の板にする (#1492)。 */
function wallAndFloor({ code, name, piece }: Thing, at: Spot): SolidDef[] {
  if (piece.kind !== "floor") return [];
  const { width: w, height: h, depth, base } = piece;
  const board = boards(code, name, at);
  return [
    board("W", { w, h }, [0, base + h / 2, 0], [0, at.yaw, 0]),
    board(
      "F",
      { w, h: depth },
      [0, base, depth / 2],
      [-Math.PI / 2, at.yaw, 0]
    ),
  ];
}
/** 2 枚の板から読み戻す。つながらなくなったものは null。 */
function floorFrom(solids: readonly SolidDef[], code: string): Thing | null {
  const [wall, floor] = ["W", "F"].map((mark) =>
    solids.find((s) => s.code === code + mark)
  );
  if (!wall || !floor) return null;
  const { w: width = 1, h: height = 1 } = wall.params;
  const thing: Thing = {
    code,
    name: wall.name,
    piece: {
      kind: "floor",
      width,
      height,
      depth: floor.params.h!,
      base: wall.pos[1] - height / 2,
    },
    spot: { x: wall.pos[0], z: wall.pos[2], yaw: (wall.rot?.[1] ?? 0) * DEG },
  };
  const again = wallAndFloor(thing, thing.spot!);
  return sameBoard(again[0]!, wall) && sameBoard(again[1]!, floor)
    ? thing
    : null;
}

/** 直角の 2 面と、乗っている面の識別子の末尾。 */
const FOLD = /^(CN\d+)([LRT])$/;
/**
 * 直角の 2 面を、左・右・乗っている面 (机や床) の 3 枚の板にする (#1480)。乗っている面は、下の辺から
 * 決まるので合わせなくてよい。`on` は、その面が下まで届くようにする点。
 */
function foldsOf(
  { code, name, piece }: Thing,
  at: Spot,
  on: readonly Vec3[]
): SolidDef[] {
  if (piece.kind !== "corner") return [];
  const { width, depth, height, base, open = 0 } = piece;
  const { wide, deep } = deskOf(piece, at, on);
  const board = boards(code, name, at);
  return [
    board(
      "L",
      { w: depth, h: height },
      [
        (Math.sin(open) * depth) / 2,
        base + height / 2,
        (Math.cos(open) * depth) / 2,
      ],
      [0, turned(at.yaw + Math.PI / 2 + open), 0]
    ),
    board(
      "R",
      { w: width, h: height },
      [width / 2, base + height / 2, 0],
      [0, at.yaw, 0]
    ),
    board(
      "T",
      { w: wide, h: deep },
      [wide / 2, base, deep / 2],
      [-Math.PI / 2, at.yaw, 0]
    ),
  ];
}
/** 3 枚の板から読み戻す。エディタで動かして、つながらなくなったものは null。 */
function cornerFrom(solids: readonly SolidDef[], code: string): Thing | null {
  const [left, right, top] = ["L", "R", "T"].map((mark) =>
    solids.find((s) => s.code === code + mark)
  );
  if (!left || !right || !top) return null;
  const yaw = (right.rot?.[1] ?? 0) * DEG;
  const [width, height] = [right.params.w!, right.params.h!];
  const seam = standing({ x: right.pos[0], z: right.pos[2], yaw }, [
    -width / 2,
    0,
    0,
  ]);
  const thing: Thing = {
    code,
    name: right.name,
    piece: {
      kind: "corner",
      width,
      height,
      depth: left.params.w!,
      base: right.pos[1] - height / 2,
      open: turned((left.rot?.[1] ?? 0) * DEG - yaw - Math.PI / 2),
    },
    spot: { x: seam[0], z: seam[2], yaw },
  };
  const again = foldsOf(thing, thing.spot!, []);
  const level =
    flat((top.rot?.[0] ?? 0) + 90) &&
    flat(top.rot?.[2]) &&
    Math.abs(top.pos[1] - thing.piece.base) < 1e-6;
  return level && sameBoard(again[0]!, left) ? thing : null;
}
/** 直角の 2 面や壁と床を 1 つにまとめた、合わせる物の並び。読めない板があれば null。 */
function thingsFrom(solids: readonly SolidDef[]): Thing[] | null {
  const out: (Thing | null)[] = [];
  for (const s of solids) {
    if (isDisplay(s)) continue;
    const [, pair, side] = FLOOR.exec(s.code) ?? [];
    if (pair) {
      if (side === "W") out.push(floorFrom(solids, pair));
      else if (!solids.some((o) => o.code === pair + "W")) return null;
      continue;
    }
    const [, code, mark] = FOLD.exec(s.code) ?? [];
    if (code) {
      if (mark === "L") out.push(cornerFrom(solids, code));
      else if (!solids.some((o) => o.code === code + "L")) return null;
      continue;
    }
    if (
      (s.kind !== "plane" && s.kind !== "box") ||
      !flat(s.rot?.[0]) ||
      !flat(s.rot?.[2])
    )
      return null;
    const { w = 1, h = 1, d = 1 } = s.params;
    const size = { width: w, height: h, base: s.pos[1] - h / 2 };
    out.push({
      code: s.code,
      name: s.name,
      piece:
        s.kind === "box"
          ? { kind: "box", ...size, depth: d }
          : { kind: "wall", ...size },
      spot: { x: s.pos[0], z: s.pos[2], yaw: (s.rot?.[1] ?? 0) * DEG },
    });
  }
  return out.every((x) => x !== null) ? out : null;
}

/** 床にまっすぐ立つ壁・箱・直角の 2 面・壁と床と、一列に並べたディスプレイだけの模型か。 */
export const venueShaped = ({ solids, rooms, points, seat }: StageScene) =>
  solids.length > 0 &&
  !rooms?.length &&
  !points?.length &&
  thingsFrom(solids) !== null &&
  (!solids.some(isDisplay) ||
    arrangeable({ solids: solids.filter(isDisplay), projectors: [], seat }));

/** 保存した模型を、この画面で直せる形に読み戻す。 */
export function readVenue({ solids, projectors }: StageScene) {
  // 仮のプロジェクタしか無ければ、物の場所もまだ仮のもの。
  const fitted = projectors.some((p) => !p.rough);
  return {
    panels: panelsOf({ solids: solids.filter(isDisplay) }),
    things: (thingsFrom(solids) ?? []).map((thing) =>
      fitted ? thing : { ...thing, spot: null }
    ),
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
  if (kind === "floor") return [...ring(0), [2, 4], [4, 5], [5, 3]];
  if (kind === "corner")
    return [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 0],
      [1, 4],
    ];
  return kind === "wall"
    ? ring(0)
    : [
        ...ring(0),
        ...ring(4),
        ...[0, 1, 2, 3].map((i): [number, number] => [i, i + 4]),
      ];
};

/** `cornersOf` の番号で囲んだ、光をさえぎる面。 */
const facesOf = ({ kind }: Piece): number[][] => {
  if (kind === "wall") return [[0, 1, 2, 3]];
  if (kind === "corner")
    return [
      [0, 1, 4, 5],
      [1, 2, 3, 4],
    ];
  if (kind === "floor")
    return [
      [0, 1, 3, 2],
      [2, 3, 5, 4],
    ];
  return [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    ...[0, 1, 2, 3].map((i) => [i, (i + 1) % 4, 4 + ((i + 1) % 4), 4 + i]),
  ];
};
/** 略図で塗る面。直角の 2 面には、乗っている面も足す (#1520)。 */
export function facesIn(thing: Thing, things: readonly Thing[]): Vec3[][] {
  const { piece, spot } = thing;
  if (!spot) return [];
  const at = cornersOf(piece).map((c) => standing(spot, c));
  const faces = facesOf(piece).map((face) => face.map((i) => at[i]!));
  if (piece.kind !== "corner") return faces;
  const { base } = piece;
  const { wide, deep } = deskOf(piece, spot, onDesk(things, base));
  const desk: Vec3[] = [
    [0, base, 0],
    [wide, base, 0],
    [wide, base, deep],
    [0, base, deep],
  ];
  return [...faces, desk.map((p) => standing(spot, p))];
}
/** ほかの物の面のすぐ裏を、面の上と見なす厚み (m)。床や壁に接した辺が、計算の誤差で消えないようにする。 */
const SKIN = 0.03;
/**
 * レンズから見える所だけにした、物の輪郭 (#1517)。面がさえぎるのは、レンズと面の縁を通る平面で囲まれた、
 * 面の裏側。その中に入る部分を、辺から除く。
 */
export function litOutline(
  eye: Vec3,
  thing: Thing,
  things: readonly Thing[]
): [Vec3, Vec3][] {
  const minus = (a: Vec3, b: Vec3) => a.map((n, i) => n - b[i]!) as Vec3;
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  /** 2 本の線を含み、`p` が正の側になる平面の向き。平面が決まらなければ null。 */
  const plane = (a: Vec3, b: Vec3, p: Vec3): Vec3 | null => {
    const n: Vec3 = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const size = Math.hypot(...n);
    const side = dot(n, p);
    if (size < 1e-9 || Math.abs(side) < 1e-6 * size) return null;
    return n.map((v) => (v / size) * Math.sign(side)) as Vec3;
  };
  /** 影の内側を `n・(p − eye) > least` で表した、平面の組。 */
  const shades = things.flatMap((other) => {
    if (!other.spot) return [];
    const skin = other === thing ? 1e-3 : SKIN;
    const at = cornersOf(other.piece).map((c) =>
      minus(standing(other.spot!, c), eye)
    );
    return facesOf(other.piece).flatMap((face) => {
      const ring = face.map((i) => at[i]!);
      const middle = [0, 1, 2].map(
        (k) => ring.reduce((sum, p) => sum + p[k]!, 0) / ring.length
      ) as Vec3;
      const back = plane(
        minus(ring[1]!, ring[0]!),
        minus(ring[2]!, ring[0]!),
        ring[0]!
      );
      const sides = ring.map((p, i) =>
        plane(p, ring[(i + 1) % ring.length]!, middle)
      );
      // 真横から見た面は、何も隠さない。
      if (!back || sides.some((side) => !side)) return [];
      return [
        [
          { n: back, least: dot(back, ring[0]!) + skin },
          ...sides.map((n) => ({ n: n!, least: 1e-3 })),
        ],
      ];
    });
  });
  return outlineOf(thing).flatMap(([a, b]) => {
    const [from, along] = [minus(a, eye), minus(b, a)];
    let open: [number, number][] = [[0, 1]];
    for (const shade of shades) {
      let [start, end] = [0, 1];
      for (const { n, least } of shade) {
        const [base, step] = [dot(n, from) - least, dot(n, along)];
        if (Math.abs(step) < 1e-9) {
          if (base <= 0) end = -1;
        } else if (step > 0) start = Math.max(start, -base / step);
        else end = Math.min(end, -base / step);
      }
      if (end <= start) continue;
      open = open.flatMap(([p, q]): [number, number][] => [
        [p, Math.min(q, start)],
        [Math.max(p, end), q],
      ]);
      open = open.filter(([p, q]) => q > p);
    }
    const at = (k: number) => a.map((n, i) => n + along[i]! * k) as Vec3;
    // 角のすぐ脇に残る切れ端は、点にしか見えない。
    const long = Math.hypot(...along);
    return open
      .filter(([p, q]) => (q - p) * long > SKIN)
      .map(([p, q]): [Vec3, Vec3] => [at(p), at(q)]);
  });
}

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
  const deep = piece.kind === "wall" ? 0 : piece.depth;
  const size = Math.max(piece.width, piece.height, deep);
  // 平たい物でも番号が重ならないようにする。
  const by = (n: number) => Math.max(n / size, 0.35);
  const corners = cornersOf({
    ...piece,
    base: 0,
    width: by(piece.width),
    height: by(piece.height),
    ...(piece.kind !== "wall" && { depth: by(deep) }),
  });
  const at =
    piece.kind === "wall"
      ? corners.map(([x, y]): Pixel => [x, -y])
      : corners.map((c) =>
          project(
            piece.kind === "box"
              ? eye
              : { ...eye, pos: [0, 2.6, 6], rot: [-0.3, 0, 0] },
            piece.kind === "box"
              ? c
              : standing({ x: 0, z: 0, yaw: facing(piece) }, c)
          )!
        );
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
