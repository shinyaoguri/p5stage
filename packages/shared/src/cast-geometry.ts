/**
 * cast の幾何 (#673 / ADR 0081 決定 9・ADR 0119 決定 4)。
 *
 * 面を出力上の四隅へ写す射影変換、四隅が凸であるかの検査、隅を動かすときの制限、作品の
 * キャンバスを仮想キャンバスへ合わせる計算を置く。四隅を合わせる cast の画面 (本体) と、
 * 作品の映像を合成する主の窓・受け側 (preview) の両方が同じ式を使う必要があるので、
 * DOM にも描画の仕組みにも依存しない形でここに集める。
 *
 * 射影変換・凸の検査・隅の制限は、dropcaster (shinyaoguri/dropcaster、MIT) の
 * `src/viewer/utils/mappingTransform.ts` から引き継いだ (ADR 0081 決定 9)。
 *
 * 座標はどれも左上が原点で、y は下向き。
 */

/** 平面上の点。 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 軸に沿った矩形。 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 大きさ。 */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** 四隅。左上 → 右上 → 右下 → 左下 の順に辺がつながる。 */
export interface Quad {
  readonly topLeft: Point;
  readonly topRight: Point;
  readonly bottomRight: Point;
  readonly bottomLeft: Point;
}

/** 四隅の名前 (辺のつながる順)。 */
export const QUAD_CORNERS = [
  "topLeft",
  "topRight",
  "bottomRight",
  "bottomLeft",
] as const;
export type QuadCorner = (typeof QUAD_CORNERS)[number];

/**
 * 行優先の 3×3 の射影行列。WebGL の列優先へ直すのは使う側で行う。最後の係数も持つ
 * (逆行列では 1 にならないため)。
 */
export type Homography = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * 遠近の強さの上限。
 *
 * 遠近の強さは、射影変換の同次座標の分母の 4 隅での最大 / 最小で、台形でいえば平行な
 * 2 辺の長さの比にあたる。凸でさえあればよいとして凸の境界すれすれまで隅を寄せると、
 * この比が数百倍になって変換がほぼ特異になり、隅のわずかな動きで映像が大きく揺れる。
 * dropcaster で測った配置では、20 倍なら隅が 1px 動いたときの映像の動きが 1px 未満に収まる。
 */
export const MAX_PERSPECTIVE_RATIO = 20;

function quadVertices(quad: Quad): Point[] {
  return QUAD_CORNERS.map((corner) => quad[corner]);
}

/** a×b (2 次元の外積の z 成分)。y 下向きでは正が見た目の時計回り。 */
function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** 矩形の四隅。 */
export function rectQuad({ x, y, width, height }: Rect): Quad {
  return {
    topLeft: { x, y },
    topRight: { x: x + width, y },
    bottomRight: { x: x + width, y: y + height },
    bottomLeft: { x, y: y + height },
  };
}

/** 各頂点での曲がり (前の辺 × 次の辺)。{@link QUAD_CORNERS} の順。 */
export function quadTurns(quad: Quad): number[] {
  const v = quadVertices(quad);
  return v.map((p, i) => {
    const prev = v[(i + 3) % 4] as Point;
    const next = v[(i + 1) % 4] as Point;
    return cross(p.x - prev.x, p.y - prev.y, next.x - p.x, next.y - p.y);
  });
}

function isFinitePoint(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/**
 * 四隅が (潰れていない) 凸の四角形か。
 *
 * 矩形を四角形へ写す射影変換は凸を凸へ写すので、凹んだ四隅や自己交差した四隅には正しい
 * 変換が無い。それでも係数は解けてしまい、同次座標の分母が映像の内側で符号を変えて、
 * 映像が四隅の外側へ反転して描かれる。
 *
 * 4 頂点の曲がりがすべて同じ符号なら凸 (4 頂点では同じ符号のまま 2 周できない)。
 * 時計回りも反時計回りも認める (左右や上下に裏返した四隅も正しく写せる)。自己交差
 * (蝶ネクタイの形) は符号が混ざるので弾かれる。
 */
export function isConvexQuad(quad: Quad): boolean {
  if (!quadVertices(quad).every(isFinitePoint)) return false;
  const turns = quadTurns(quad);
  const eps = 1e-9;
  return turns.every((t) => t > eps) || turns.every((t) => t < -eps);
}

/** n·p >= c の半平面 (n は単位法線)。 */
interface HalfPlane {
  readonly nx: number;
  readonly ny: number;
  readonly c: number;
}

/**
 * 四隅の `corner` を `target` へ動かしたいときの、実際の移動先。
 *
 * - 動かしても凸のままで、遠近の強さが上限 ({@link MAX_PERSPECTIVE_RATIO}) 以下なら
 *   `target` をそのまま返す
 * - 元の四隅がそもそも凸でないなら制限しない。ここで止めると、隅を動かして直すことも
 *   できなくなるため
 * - それ以外は、条件を満たす領域のうち `target` にいちばん近い点を返す。限界を越えて
 *   引っぱると、隅はその場で止まらず境界に沿って滑る
 * - 元の四隅の遠近の強さがすでに上限を越えていれば、上限の代わりに「いまより強くしない」を
 *   条件にする。いまの位置が必ず条件を満たすので、触った隅が飛ばない
 *
 * 4 つの曲がりは動かす隅について 1 次式なので、「曲がり j >= 曲がり k / 上限」はどの組も
 * 半平面になる。条件を満たす領域はその共通部分 (凸多角形) で、最近点は 1 つに決まる。
 */
export function constrainQuadCorner(
  quad: Quad,
  corner: QuadCorner,
  target: Point
): Point {
  if (!isConvexQuad(quad)) return { x: target.x, y: target.y };

  const origin = quad[corner];
  const s = Math.sign(quadTurns(quad)[0] as number);
  // 向きを掛けた曲がり (凸なら 4 つとも正) を、P = origin + (dx, dy) の 1 次式として求める
  const turnsAt = (dx: number, dy: number): number[] =>
    quadTurns({
      ...quad,
      [corner]: { x: origin.x + dx, y: origin.y + dy },
    }).map((t) => s * t);
  const base = turnsAt(0, 0);
  const gx = turnsAt(1, 0).map((t, j) => t - (base[j] as number));
  const gy = turnsAt(0, 1).map((t, j) => t - (base[j] as number));

  const rho = Math.min(
    1 / MAX_PERSPECTIVE_RATIO,
    Math.min(...base) / Math.max(...base)
  );

  // t_j - rho·t_k >= 0 を、すべての組 (j, k) について半平面にする
  const planes: HalfPlane[] = [];
  for (let j = 0; j < 4; j++) {
    for (let k = 0; k < 4; k++) {
      if (j === k) continue;
      const ax = (gx[j] as number) - rho * (gx[k] as number);
      const ay = (gy[j] as number) - rho * (gy[k] as number);
      const len = Math.hypot(ax, ay);
      if (len < 1e-12) continue;
      const nx = ax / len;
      const ny = ay / len;
      const atOrigin = ((base[j] as number) - rho * (base[k] as number)) / len;
      planes.push({ nx, ny, c: nx * origin.x + ny * origin.y - atOrigin });
    }
  }

  const tol = 1e-6;
  const inside = (p: Point): boolean =>
    planes.every((h) => h.nx * p.x + h.ny * p.y >= h.c - tol);
  if (inside(target)) return { x: target.x, y: target.y };

  // 最近点の候補: 各境界線への垂線の足と、境界線どうしの交点 (領域の頂点)
  const candidates: Point[] = [];
  for (const h of planes) {
    const d = h.c - (h.nx * target.x + h.ny * target.y);
    candidates.push({ x: target.x + d * h.nx, y: target.y + d * h.ny });
  }
  for (let a = 0; a < planes.length; a++) {
    for (let b = a + 1; b < planes.length; b++) {
      const h1 = planes[a] as HalfPlane;
      const h2 = planes[b] as HalfPlane;
      const det = cross(h1.nx, h1.ny, h2.nx, h2.ny);
      if (Math.abs(det) < 1e-12) continue;
      candidates.push({
        x: (h1.c * h2.ny - h2.c * h1.ny) / det,
        y: (h1.nx * h2.c - h2.nx * h1.c) / det,
      });
    }
  }

  let best: Point | null = null;
  let bestDist = Infinity;
  for (const p of candidates) {
    if (!inside(p)) continue;
    const dist = Math.hypot(p.x - target.x, p.y - target.y);
    if (dist < bestDist) {
      best = p;
      bestDist = dist;
    }
  }
  // 候補が数値誤差ですべて弾かれたら動かさない (いまの位置は必ず条件を満たす)
  return best ?? { x: origin.x, y: origin.y };
}

/**
 * 単位矩形 (0,0)-(1,1) を四隅へ写す射影変換。
 *
 *   x' = (a·u + b·v + c) / (g·u + h·v + 1)
 *   y' = (d·u + e·v + f) / (g·u + h·v + 1)
 *
 * の 8 つの係数を、4 隅の写り先から閉じた式で解く (Heckbert の式)。潰れた・凸でない・
 * 有限でない四隅は null (映さない)。
 */
export function quadHomography(quad: Quad): Homography | null {
  if (!isConvexQuad(quad)) return null;

  const { topLeft: p0, topRight: p1, bottomRight: p2, bottomLeft: p3 } = quad;

  const det = (p1.x - p2.x) * (p3.y - p2.y) - (p3.x - p2.x) * (p1.y - p2.y);
  if (Math.abs(det) < 1e-9) return null;

  const rhsX = p0.x + p2.x - p1.x - p3.x;
  const rhsY = p0.y + p2.y - p1.y - p3.y;
  const g = (rhsX * (p3.y - p2.y) - (p3.x - p2.x) * rhsY) / det;
  const h = ((p1.x - p2.x) * rhsY - rhsX * (p1.y - p2.y)) / det;

  const a = p1.x * (g + 1) - p0.x;
  const b = p3.x * (h + 1) - p0.x;
  const c = p0.x;
  const d = p1.y * (g + 1) - p0.y;
  const e = p3.y * (h + 1) - p0.y;
  const f = p0.y;

  const matrix: Homography = [a, b, c, d, e, f, g, h, 1];
  return matrix.every(Number.isFinite) ? matrix : null;
}

/** 逆変換。特異・有限でない行列は null。 */
export function invertHomography(matrix: Homography): Homography | null {
  if (!matrix.every(Number.isFinite)) return null;
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const D = f * g - d * i;
  const E = a * i - c * g;
  const F = c * d - a * f;
  const G = d * h - e * g;
  const H = b * g - a * h;
  const I = a * e - b * d;
  const det = a * A + b * D + c * G;
  if (det === 0 || !Number.isFinite(det)) return null;
  const inverse: Homography = [
    A / det,
    B / det,
    C / det,
    D / det,
    E / det,
    F / det,
    G / det,
    H / det,
    I / det,
  ];
  return inverse.every(Number.isFinite) ? inverse : null;
}

/** 同次座標の除算を含む点の変換。無限遠・有限でない結果は null。範囲の外もそのまま返す。 */
export function transformPoint(matrix: Homography, point: Point): Point | null {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const w = g * point.x + h * point.y + i;
  if (w === 0 || !Number.isFinite(w)) return null;
  const x = (a * point.x + b * point.y + c) / w;
  const y = (d * point.x + e * point.y + f) / w;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * 作品のキャンバスを仮想キャンバスへ合わせる方法 (ADR 0119 決定 4)。
 *
 * - `contain` (収める・既定): 縦横比を保って全体を収める。余りは黒い帯 (投影では光を出さない)
 * - `cover` (埋める): 縦横比を保って全面を埋める。はみ出した端が切れる
 * - `stretch` (引き伸ばす): 仮想キャンバスにぴったり合わせる。縦横比が崩れる
 */
export const CAST_FIT_MODES = ["contain", "cover", "stretch"] as const;
export type CastFitMode = (typeof CAST_FIT_MODES)[number];

/** 既定の合わせ方。 */
export const DEFAULT_CAST_FIT_MODE: CastFitMode = "contain";

/**
 * 作品のキャンバス (`content`) を仮想キャンバス (`frame`) に合わせたとき、作品を描く矩形
 * (仮想キャンバスの座標)。`contain` では矩形が仮想キャンバスの内側に、`cover` では外側に
 * はみ出す。中央に寄せる。大きさが 0 以下・有限でないときは仮想キャンバス全体を返す
 * (作品の大きさがまだ分からない間に引き伸ばしで描いても、壊れはしないため)。
 */
export function fitRect(content: Size, frame: Size, mode: CastFitMode): Rect {
  const whole: Rect = { x: 0, y: 0, width: frame.width, height: frame.height };
  const valid = (s: Size): boolean =>
    Number.isFinite(s.width) &&
    Number.isFinite(s.height) &&
    s.width > 0 &&
    s.height > 0;
  if (mode === "stretch" || !valid(content) || !valid(frame)) return whole;

  const sx = frame.width / content.width;
  const sy = frame.height / content.height;
  const scale = mode === "contain" ? Math.min(sx, sy) : Math.max(sx, sy);
  const width = content.width * scale;
  const height = content.height * scale;
  return {
    x: (frame.width - width) / 2,
    y: (frame.height - height) / 2,
    width,
    height,
  };
}

/** 四隅の辺ごとの幅。 */
export interface Edges {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** 四隅を順に結んだときの、辺の並び。 */
export const EDGE_KEYS = [
  "top",
  "right",
  "bottom",
  "left",
] as const satisfies readonly (keyof Edges)[];

/**
 * 四隅の辺からの近さ。辺ごとに、点 (x, y, 1) に掛けると、辺の上で 0、内側へ幅のぶん入った所で 1 に
 * なる 3 つの係数を返す (#1458)。幅が 0 の辺は、どこでも 1。並びは {@link EDGE_KEYS}。
 */
export function edgeRamps(
  quad: Quad,
  widths: Edges
): [number, number, number][] {
  const v = quadVertices(quad);
  // 裏返した四隅でも、内側を正にする。
  const turn = Math.sign(quadTurns(quad)[0]!);
  return EDGE_KEYS.map((key, i) => {
    const width = widths[key];
    if (width <= 0) return [0, 0, 1];
    const [from, to] = [v[i]!, v[(i + 1) % 4]!];
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const by = turn / (Math.hypot(dx, dy) * width);
    const [a, b] = [-dy * by, dx * by];
    return [a, b, -(a * from.x + b * from.y)];
  });
}
