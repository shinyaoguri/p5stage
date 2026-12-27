/** 横に並べたパネルの大きさと最小化 (#1402)。画面に触らない計算だけを置く。 */

export interface PaneLayout {
  /** パネルごとの大きさの比。最小化している間も残す。 */
  readonly sizes: readonly number[];
  readonly closed: readonly boolean[];
}

/** 隣り合う 2 枚の合計に対する、いちばん小さい割合。 */
const LEAST = 0.15;

export const evenPanes = (count: number): PaneLayout => ({
  sizes: Array<number>(count).fill(1),
  closed: Array<boolean>(count).fill(false),
});

/** 保存した文字列を読む。読めなければ均等に並べる。 */
export function readPanes(saved: string | null, count: number): PaneLayout {
  try {
    const { sizes, closed } = JSON.parse(saved ?? "") as Partial<PaneLayout>;
    if (
      Array.isArray(sizes) &&
      Array.isArray(closed) &&
      sizes.length === count &&
      closed.length === count &&
      sizes.every((n) => Number.isFinite(n) && n > 0.01 && n < 100) &&
      closed.every((n) => typeof n === "boolean") &&
      closed.includes(false)
    )
      return { sizes, closed };
  } catch {
    // 下で均等にする。
  }
  return evenPanes(count);
}

/** 最小化するか、元に戻す。最後の 1 枚は最小化しない。 */
export function togglePane(layout: PaneLayout, index: number): PaneLayout {
  const closed = layout.closed.map((n, i) => (i === index ? !n : n));
  return closed.includes(false) ? { ...layout, closed } : layout;
}

/** 境目 `gap` (`gap` 番目とその次の間) で大きさを分け合う 2 枚。片側がすべて最小化なら null。 */
export function besideGap(
  { closed }: PaneLayout,
  gap: number
): readonly [number, number] | null {
  const before = closed.lastIndexOf(false, gap);
  const after = closed.indexOf(false, gap + 1);
  return before < 0 || after < 0 ? null : [before, after];
}

/** 境目の位置。両隣の合計に対する、手前のパネルの割合。 */
export function shareAt(layout: PaneLayout, gap: number): number {
  const pair = besideGap(layout, gap);
  if (pair === null) return 0.5;
  const [a, b] = pair.map((i) => layout.sizes[i]!) as [number, number];
  return a / (a + b);
}

/** 境目を動かす。ほかのパネルの大きさは変えない。 */
export function withShare(
  layout: PaneLayout,
  gap: number,
  share: number
): PaneLayout {
  const pair = besideGap(layout, gap);
  if (pair === null || !Number.isFinite(share)) return layout;
  const [a, b] = pair;
  const both = layout.sizes[a]! + layout.sizes[b]!;
  const part = both * Math.min(1 - LEAST, Math.max(LEAST, share));
  return {
    ...layout,
    sizes: layout.sizes.map((n, i) =>
      i === a ? part : i === b ? both - part : n
    ),
  };
}
