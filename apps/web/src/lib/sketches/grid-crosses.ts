/**
 * 一覧の交点の十字 (#417 / ADR 0064 追記「一覧」)。DOM に触らない部分だけを置く
 * (単体テストのため)。描くのは scripts/ui/sketch-grid.ts。
 *
 * - 十字は作品と作品の間の**交点ごと**に打つ。列の数は幅で変わるので、決め打ちの列数からは
 *   出さず、実際に並んだ位置 (各タイルの矩形) から測る
 * - 打つのは **4 つの作品が接する点**だけ。上の行で隣り合う 2 枚と、下の行で同じ境目を
 *   挟む 2 枚がそろう所。最後の行が欠けた所は、その行に作品がある境目にだけ打つことになる。
 *   外周 (作品と地の境) には打たない
 * - 十字と、その下に敷く縁 (地の色の少し太く長い十字) は、それぞれ**1 つの閉じた形**で描く。
 *   2 本の線を重ねて描くと、縁が線ごとに付いて交わる所にもう一方の縁が見えてしまう
 */

/** タイルの矩形。グリッドの左上からの位置 (px)。 */
export interface TileRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * 同じ行・同じ境目とみなす誤差 (px)。グリッドの `1fr` は端数の幅 (55.05px など) を作り、
 * 測った値は要素ごとに僅かにずれうる。タイルの最小幅 (96px) よりずっと小さければよい。
 */
const TOLERANCE = 1;

const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOLERANCE;

/** 矩形を行に束ねる (上から順、行の中は左から順)。 */
function rowsOf(rects: readonly TileRect[]): TileRect[][] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: TileRect[][] = [];
  for (const rect of sorted) {
    const row = rows.at(-1);
    if (row !== undefined && near(row[0]!.y, rect.y)) row.push(rect);
    else rows.push([rect]);
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  return rows;
}

/** 十字を打つ点 (十字の中心) を、上の行から順に返す。 */
export function gridCrossPoints(rects: readonly TileRect[]): Point[] {
  const rows = rowsOf(rects);
  const points: Point[] = [];
  for (let r = 0; r + 1 < rows.length; r++) {
    const upper = rows[r]!;
    const lower = rows[r + 1]!;
    const upperBottom = Math.max(...upper.map((t) => t.y + t.height));
    const lowerTop = Math.min(...lower.map((t) => t.y));
    const y = (upperBottom + lowerTop) / 2;
    for (let i = 0; i + 1 < upper.length; i++) {
      const left = upper[i]!;
      const right = upper[i + 1]!;
      const leftEdge = left.x + left.width;
      const below = lower.findIndex((t) => near(t.x + t.width, leftEdge));
      const belowRight = below === -1 ? undefined : lower[below + 1];
      if (belowRight === undefined || !near(belowRight.x, right.x)) continue;
      points.push({ x: (leftEdge + right.x) / 2, y });
    }
  }
  return points;
}

/**
 * 中心 `center`・全長 `length`・線の太さ `width` の十字を、12 頂点の閉じた多角形で返す
 * (上の腕の左上から時計回り)。
 */
export function crossPolygon(
  center: Point,
  length: number,
  width: number
): Point[] {
  const { x, y } = center;
  const h = length / 2;
  const w = width / 2;
  return [
    { x: x - w, y: y - h },
    { x: x + w, y: y - h },
    { x: x + w, y: y - w },
    { x: x + h, y: y - w },
    { x: x + h, y: y + w },
    { x: x + w, y: y + w },
    { x: x + w, y: y + h },
    { x: x - w, y: y + h },
    { x: x - w, y: y + w },
    { x: x - h, y: y + w },
    { x: x - h, y: y - w },
    { x: x - w, y: y - w },
  ];
}

const fmt = (n: number): string => String(Math.round(n * 1000) / 1000);

/** 点ごとの十字を 1 本の SVG パス (`d`) にまとめる。点が無ければ空文字。 */
export function crossesPath(
  points: readonly Point[],
  length: number,
  width: number
): string {
  return points
    .map((point) => {
      const [first, ...rest] = crossPolygon(point, length, width);
      return `M${fmt(first!.x)} ${fmt(first!.y)}${rest
        .map((p) => `L${fmt(p.x)} ${fmt(p.y)}`)
        .join("")}Z`;
    })
    .join("");
}
