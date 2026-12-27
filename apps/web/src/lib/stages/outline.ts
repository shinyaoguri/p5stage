// 平面の上の輪郭を調べる (ADR 1364)。長さは m。
import { SAME } from "./locate";

export type Vec2 = [number, number];
export type Edge = [Vec2, Vec2];
export const MAX_OUTLINE = 32;

const gap = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
/** 辺を延ばした線からの離れ。向きで符号が変わる。 */
const side = ([a, b]: Edge, p: Vec2) =>
  ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / gap(a, b);
const inside = ([a, b]: Edge, p: Vec2, touch: number) => {
  const length = gap(a, b);
  const t =
    ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length;
  return t > touch && t < length - touch;
};
/** 2 本の辺が交わるか重なる。touch に満たない触れ合いは、測ったずれとみなす。 */
function crosses(p: Edge, q: Edge, touch: number) {
  const [a, b] = q.map((end) => side(p, end)) as Vec2;
  const [c, d] = p.map((end) => side(q, end)) as Vec2;
  const near = (n: number) => Math.abs(n) < touch;
  const middle = ([s, e]: Edge): Vec2 => [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2];
  if (near(a) && near(b))
    return (
      q.some((end) => inside(p, end, touch)) ||
      p.some((end) => inside(q, end, touch)) ||
      gap(middle(p), middle(q)) < touch
    );
  return a * b < 0 && c * d < 0 && ![a, b, c, d].some(near);
}
/** 交わるか、折り返して重なる 2 本の辺の番号。 */
export function crossing(edges: Edge[], touch = SAME): Vec2 | null {
  for (let i = 0; i < edges.length; i++)
    for (let k = 0; k < i; k++)
      if (crosses(edges[k]!, edges[i]!, touch)) return [k, i];
  return null;
}
export const loop = (points: Vec2[]): Edge[] =>
  points.map((p, i) => [p, points[(i + 1) % points.length]!]);
/** 囲む面積。左回りなら正。 */
export const areaOf = (points: Vec2[]) =>
  loop(points).reduce((sum, [a, b]) => sum + a[0] * b[1] - a[1] * b[0], 0) / 2;
/** 保存した輪郭が、左回りの 面 1 枚になるか。作るときより緩い境目で見る。 */
export const validOutline = (points: Vec2[]) =>
  points.length >= 3 &&
  points.length <= MAX_OUTLINE &&
  areaOf(points) > 0 &&
  loop(points).every(([a, b]) => gap(a, b) >= SAME / 2) &&
  !crossing(loop(points), SAME / 2);
