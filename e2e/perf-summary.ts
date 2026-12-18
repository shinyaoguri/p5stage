/**
 * 体感の計測 (`e2e/perf.spec.ts`、#18) の回ごとの値を、回線ごとの 1 行にまとめる。
 *
 * 補完が効き始めるまでは、取れない回がある (#985)。取れた回だけの中央値を出すと、
 * 5 回中 2 回が取れなかったことが表から消え、取れた回が減ったのか速くなったのかを
 * 前後の比較で区別できない。そこで**取れた回の数 (k/N) を中央値と並べて**残す。
 * 取れなかった回の値を作って中央値に混ぜることはしない (60 秒の打ち切りを値にすると、
 * 打ち切りの長さが中央値を決めてしまう)。
 */

/** 値の並びの中央値。偶数個なら真ん中の 2 つの平均。空の並びには中央値が無い。 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("空の並びに中央値はありません");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** 取れない回がある値 (null が取れなかった回) を、回線ごとにまとめたもの。 */
export interface ObservedSummary {
  /** 値が取れた回の数 (k)。 */
  readonly observed: number;
  /** 測った回の数 (N)。 */
  readonly runs: number;
  /** 取れた回だけの中央値。1 回も取れなければ null。 */
  readonly median: number | null;
}

export function summarizeObserved(
  values: readonly (number | null)[]
): ObservedSummary {
  const present = values.filter((value): value is number => value !== null);
  return {
    observed: present.length,
    runs: values.length,
    median: present.length === 0 ? null : median(present),
  };
}

/** 表に出す時間。取れなければ「取れず」。 */
export function formatMs(value: number | null): string {
  return value === null ? "取れず" : `${value}ms`;
}

/** 表に出す観測の回数 (`観測 3/5`)。 */
export function formatObserved(
  summary: Pick<ObservedSummary, "observed" | "runs">
): string {
  return `観測 ${summary.observed}/${summary.runs}`;
}

/** 表に出す各回の値を、測った順に並べる。取れなかった回は「未観測」。 */
export function formatRuns(values: readonly (number | null)[]): string {
  return values
    .map((value) => (value === null ? "未観測" : `${value}`))
    .join("、");
}
