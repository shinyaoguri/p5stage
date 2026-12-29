// ディスプレイを、床からの高さと、ほかのディスプレイからの間隔だけで並べる (#1449)。長さは m。
import {
  projected,
  type ProjectorDef,
  type SolidDef,
  type StageScene,
  type Vec3,
} from "./model";

/** 画面の対角 1 インチ (m)。 */
export const INCH = 0.0254;
export const SIDES = ["right", "left", "above", "below"] as const;
export type Side = (typeof SIDES)[number];
export interface Panel {
  code: string;
  name: string;
  width: number;
  height: number;
  /** 送る映像の幅と高さ (px)。 */
  pixels: [number, number];
  /** 床から画面の下の辺まで。上か下に並べるときは、間隔から決まるので使わない。 */
  base: number;
  /** 並べる相手。先に置いた物だけを指せる。最初の 1 台では使わない。 */
  to: number;
  side: Side;
  /** 間隔。平らな面に映すプロジェクタどうしなら、負の値で重なりの幅を表す (#1493)。 */
  gap: number;
}
/** 正面から見た置き場所。`x` は中央、`y` は下の辺。 */
export interface Place {
  x: number;
  y: number;
}

/** 対角と、送る映像の縦横比から、実寸を決める。 */
export function sized(inches: number, [width, height]: Panel["pixels"]) {
  const scale = (inches * INCH) / Math.hypot(width, height);
  return { width: width * scale, height: height * scale };
}
export const inchesOf = ({ width, height }: Panel) =>
  Math.hypot(width, height) / INCH;

export const stacked = ({ side }: Panel) =>
  side === "above" || side === "below";

/** 最初の 1 台の中央を 0 とした置き場所。 */
export function placesOf(panels: readonly Panel[]): Place[] {
  const out: Place[] = [];
  for (const [i, p] of panels.entries()) {
    const near = out[p.to];
    const by = panels[p.to];
    if (!i || !near || !by) {
      out.push({ x: 0, y: p.base });
      continue;
    }
    const step = (by.width + p.width) / 2 + p.gap;
    out.push(
      {
        right: { x: near.x + step, y: p.base },
        left: { x: near.x - step, y: p.base },
        above: { x: near.x, y: near.y + by.height + p.gap },
        below: { x: near.x, y: near.y - p.gap - p.height },
      }[p.side]
    );
  }
  return out;
}

/** 並べる相手と重ねられる幅。ディスプレイは重ならないので 0。 */
export function lapMax(panels: readonly Panel[], at: number): number {
  const me = panels[at]!;
  const by = panels[me.to];
  if (!at || !by || !projected(me) || !projected(by)) return 0;
  return stacked(me)
    ? Math.min(me.height, by.height)
    : Math.min(me.width, by.width);
}

/** `from` 番から数えて、まだ使っていない識別子。 */
export function freeCode(
  mark: string,
  used: readonly { code?: string }[],
  from = 1
): string {
  let n = from;
  while (used.some(({ code }) => code === `${mark}${n}`)) n++;
  return `${mark}${n}`;
}
/** 同じ種類の前の 1 台と同じ大きさで、右隣に足す。`from` は、プロジェクタの番号。 */
export function nextPanel(
  panels: readonly Panel[],
  light = false,
  from = 1
): Panel {
  const same = panels.findLast((p) => projected(p) === light);
  const pixels: Panel["pixels"] = same ? [...same.pixels] : [1920, 1080];
  return {
    // eslint-disable-next-line p5stage/both-languages -- 保存する既定の名前。見せるときに stage-names.ts で訳す
    name: light ? "プロジェクタの画面" : "ディスプレイ",
    code: freeCode(light ? "PS" : "DP", panels, from),
    ...(same
      ? { width: same.width, height: same.height }
      : sized(light ? 100 : 55, pixels)),
    pixels,
    base: panels.length ? Math.max(0, placesOf(panels).at(-1)!.y) : 0.8,
    to: Math.max(0, panels.length - 1),
    side: "right",
    gap: 0.05,
  };
}

/** 並べたディスプレイを、正面を客席に向けて置く。左右の中央を 0 にする。 */
export function solidsOf(panels: readonly Panel[]): SolidDef[] {
  const places = placesOf(panels);
  const edges = places.flatMap(({ x }, i) => [
    x - panels[i]!.width / 2,
    x + panels[i]!.width / 2,
  ]);
  const middle = (Math.min(...edges) + Math.max(...edges)) / 2;
  return panels.map(({ code, name, width, height, pixels }, i) => ({
    code,
    name,
    kind: "display",
    params: { w: width, h: height },
    pos: [places[i]!.x - middle, places[i]!.y + height / 2, 0],
    rot: [0, 0, 0],
    room: false,
    floorTone: false,
    pixels,
  }));
}

/** この並べ方で直せる模型か。向きや奥行きを変えたものと、ほかの物があるものは直せない。 */
export const arrangeable = ({ solids, rooms, points }: StageScene) =>
  solids.length > 0 &&
  !rooms?.length &&
  !points?.length &&
  solids.every(
    ({ kind, pos, rot }) =>
      kind === "display" && pos[2] === 0 && !rot?.some((n) => n !== 0)
  );

/** 保存した位置から、隣り合う相手と間隔を読み戻す。 */
export function panelsOf({ solids }: Pick<StageScene, "solids">): Panel[] {
  const near = (n: number) => Math.round(n * 1e6) / 1e6;
  const all = solids.map((s) => ({
    x: s.pos[0],
    y: near(s.pos[1] - s.params.h! / 2),
    w: s.params.w!,
    h: s.params.h!,
  }));
  return solids.map((s, i) => {
    const me = all[i]!;
    type Option = Pick<Panel, "to" | "side" | "gap"> & {
      far: number;
      /** この相手からの間隔か重なりで、言い表せる。 */
      plain: boolean;
    };
    const options = all.slice(0, i).flatMap((o, to): Option[] => {
      const across = near(Math.abs(me.x - o.x) - (me.w + o.w) / 2);
      const up = me.y >= o.y;
      const down = near(up ? me.y - o.y - o.h : o.y - me.y - me.h);
      const middle = Math.abs(me.x - o.x) < 1e-6;
      const lap =
        projected(s) && projected(solids[to]!) && across < 0 && down < 0;
      const beside: Option = {
        to,
        side: me.x < o.x ? "left" : "right",
        gap: across,
        // 重なった物は、すぐ隣にある。高さの違う物より、並んだ物を相手に選ぶ。
        far: Math.max(across, 0) + Math.abs(me.y - o.y),
        plain: across >= 0 || (lap && !middle),
      };
      const over: Option = {
        to,
        side: up ? "above" : "below",
        gap: down,
        far: Math.max(down, 0),
        plain: middle && (down >= 0 || lap),
      };
      return over.plain ? [beside, over] : [beside];
    });
    // 離れが同じなら、後に置いた物を相手にする。
    const plain = options.filter((option) => option.plain);
    const pick = (plain.length ? plain : options).reduce<Option | undefined>(
      (a, b) => (a && a.far < b.far - 1e-6 ? a : b),
      undefined
    );
    return {
      code: s.code,
      name: s.name,
      width: me.w,
      height: me.h,
      pixels: s.pixels!,
      base: me.y,
      to: pick?.to ?? 0,
      side: pick?.side ?? "right",
      gap: pick?.gap ?? 0.05,
    };
  });
}

/** 1 台を外す。残りは、今の置き場所のまま並べる相手を選び直す。 */
export function without(panels: readonly Panel[], at: number): Panel[] {
  if (at === panels.length - 1) return panels.slice(0, -1);
  return panelsOf({ solids: solidsOf(panels).filter((_, i) => i !== at) });
}

/** まだ実物に合わせていないプロジェクタ (ADR 1144)。 */
export const roughProjector = (code: string): ProjectorDef => ({
  code,
  pos: [0.8, 2.85, 2.6],
  target: [0, 1.2, -3],
  width: 1920,
  height: 1080,
  throwRatio: 1.4,
  // eslint-disable-next-line p5stage/both-languages -- 保存する識別子と既定の名前。見せるときに stage-names.ts で訳す
  mount: "新しい置き場所",
  rough: true,
});
export const roughProjectors = (count: number) =>
  Array.from({ length: count }, (_, i) => roughProjector(`PJ${i + 1}`));

/** 並び全体が見える、正面の客席。 */
export function seatFor(solids: readonly SolidDef[]): Vec3 {
  const wide = Math.max(
    ...solids.map((s) => Math.abs(s.pos[0]) + s.params.w! / 2)
  );
  return [0, 0, Math.max(2.2, Math.round(wide * 20) / 10)];
}
