// 合わせた角の中から、番号や位置を取り違えていそうな角を見つける (#1480)。
import {
  fitVenue,
  type Fitted,
  type Lamp,
  type Mark,
  type Piece,
} from "./venue-fit";

/** 角のずれの目安 (px) が、幅 1920 の画面でこれより小さければ、どの角も疑わない。 */
const FINE = 4;
/** 外すと、残りのずれがここまで減る角を疑う。 */
const DROP = 0.6;
/** 同じくらい疑わしい角がこれより多ければ、どれとも言えない。 */
const MOST = 2;

/** 求めるものの数を除いた、角 1 つあたりのずれ。そろわないときは Infinity。 */
function spread(
  fitted: Fitted,
  pieces: readonly Piece[],
  lamps: readonly Lamp[],
  marks: readonly Mark[]
) {
  if (!fitted.ok) return Infinity;
  const { misses, spots } = fitted.fit;
  const lit = new Set(marks.map((m) => m.lamp));
  const solved = pieces.reduce((sum, piece, i) => {
    if (!spots[i]) return sum;
    const more =
      piece.kind === "corner"
        ? 1
        : piece.kind === "box"
          ? (piece.free?.length ?? 0)
          : 0;
    return sum + 3 + more;
  }, -3);
  const unknown = [...lit].reduce(
    (sum, i) => sum + (lamps[i]!.known ? 7 : 8),
    solved
  );
  const left = 2 * misses.length - unknown;
  return left > 0
    ? Math.sqrt(misses.reduce((sum, n) => sum + n * n, 0) / left)
    : Infinity;
}

/**
 * 1 つずつ外して求め直し、ほかの角がそろうようになる角を探す。求めた後のずれは、間違えた 1 つから
 * ほかの角へも散るので、ずれの大きい順では当たらない。1 か所の計算ごとに `pause` を待つ。
 * 途中で `pause` が false を返したら、やめて空を返す。
 */
export async function doubtful(
  pieces: readonly Piece[],
  lamps: readonly Lamp[],
  marks: readonly Mark[],
  pause: () => Promise<boolean>,
  /** 全部の角で求めた結果。もう求めてあれば渡す。 */
  fitted: Fitted = fitVenue(pieces, lamps, marks)
): Promise<Mark[]> {
  const all = spread(fitted, pieces, lamps, marks);
  const wide = Math.max(...marks.map((m) => lamps[m.lamp]!.width));
  if (all < (FINE * wide) / 1920) return [];
  const left: number[] = [];
  for (const mark of marks) {
    if (!(await pause())) return [];
    const rest = marks.filter((m) => m !== mark);
    left.push(spread(fitVenue(pieces, lamps, rest), pieces, lamps, rest));
  }
  const best = Math.min(...left);
  if (!(best < all * DROP)) return [];
  const found = marks.filter((_, i) => left[i]! <= best * 1.5);
  return found.length > MOST ? [] : found;
}
