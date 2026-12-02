/**
 * 管理画面のグラフの座標 (#200 / ADR 0034)。
 *
 * グラフはサーバで描くインライン SVG なので、座標の計算はここに純関数として置き、
 * テンプレートは返ってきた文字列を `d` 属性に流すだけにする。
 */

/** SVG の座標 1 点。 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 座標を小数 2 桁に丸める (SVG の文字列を短く保つ)。 */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 値の列を `width × height` の枠に並べる。左が古く右が新しい。
 *
 * 縦の範囲は値の最小から最大まで (0 から始めない)。累計の数 (ユーザー数など) を
 * 0 から描くと増え方が線に埋もれるため。範囲が潰れる (値が 1 つ・全部同じ) ときは
 * 枠の真ん中に横一線で置く。上下に `inset` だけ余白を残し、線の太さが切れないようにする。
 *
 * 横は `slots` 日分の目盛りで切り、値は**右詰め**で置く。記録が数日分しか無いときに
 * 2 点を枠いっぱいに引き伸ばすと、急に伸びたように見えるため。1 点だけなら右端 (= いま)。
 */
export function scalePoints(
  values: readonly number[],
  width: number,
  height: number,
  inset = 2,
  slots = values.length
): Point[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const top = inset;
  const bottom = height - inset;
  const count = Math.max(slots, values.length);
  const step = count > 1 ? width / (count - 1) : 0;
  const offset = count - values.length;

  return values.map((value, index) => ({
    x: round(count > 1 ? (offset + index) * step : width),
    y: round(
      span === 0 ? height / 2 : bottom - ((value - min) / span) * (bottom - top)
    ),
  }));
}

/** 折れ線の `d`。点が無ければ空文字。 */
export function linePath(points: readonly Point[]): string {
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`)
    .join(" ");
}

/** 折れ線の下を底 (`baseline`) まで塗る面の `d`。2 点未満では面にならないので空文字。 */
export function areaPath(points: readonly Point[], baseline: number): string {
  if (points.length < 2) return "";
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${linePath(points)} L${last.x} ${baseline} L${first.x} ${baseline} Z`;
}

/** 前と比べた増減。 */
export interface Delta {
  readonly diff: number;
  readonly direction: "up" | "down" | "flat";
}

/** 比べる相手が無い (記録が 7 日分たまっていない) ときは `null`。 */
export function delta(
  current: number,
  previous: number | undefined
): Delta | null {
  if (previous === undefined) return null;
  const diff = current - previous;
  return { diff, direction: diff > 0 ? "up" : diff < 0 ? "down" : "flat" };
}

/** 容量の使い具合の段階。80% 以上で `warn`、上限を超えたら `over`。 */
export type UsageLevel = "ok" | "warn" | "over";

export const USAGE_WARN_RATIO = 0.8;

export function usageLevel(bytes: number, quotaBytes: number): UsageLevel {
  // 上限 0 の人が何か持っていれば超過として扱う (割り算はしない)。
  if (quotaBytes <= 0) return bytes > 0 ? "over" : "ok";
  const ratio = bytes / quotaBytes;
  if (ratio > 1) return "over";
  return ratio >= USAGE_WARN_RATIO ? "warn" : "ok";
}

/** 使用率の棒の長さ (0–1)。上限を超えても棒は枠いっぱいで止める。 */
export function usageRatio(bytes: number, quotaBytes: number): number {
  if (quotaBytes <= 0) return bytes > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, bytes / quotaBytes));
}

/** 棒 1 本の矩形。 */
export interface Bar {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 棒グラフの並び。`bars[i]` が `null` の日は値が無い (棒も描かない)。 */
export interface BarLayout {
  readonly bars: readonly (Bar | null)[];
  /** 値 0 の線の y。負の値は ここから下へ伸びる。 */
  readonly baseline: number;
  /** 1 日分の横幅 (ホバーの当たり判定に使う)。 */
  readonly slot: number;
}

/**
 * 値の列を `width × height` の棒に並べる。縦の範囲は必ず 0 を含める
 * (増分の棒は 0 からの長さで読むもので、途中から切ると大小を見誤る)。
 * 隣の棒とは `gap` だけ空ける。
 */
export function barLayout(
  values: readonly (number | null)[],
  width: number,
  height: number,
  gap = 1
): BarLayout {
  if (values.length === 0) return { bars: [], baseline: height, slot: 0 };
  const present = values.filter((value): value is number => value !== null);
  const low = Math.min(0, ...present);
  const high = Math.max(0, ...present);
  const span = high - low;
  const baseline = span === 0 ? height : (high / span) * height;
  const slot = width / values.length;
  const barWidth = Math.max(slot - gap, 0.5);

  const bars = values.map((value, index) => {
    if (value === null) return null;
    const length = span === 0 ? 0 : (Math.abs(value) / span) * height;
    return {
      x: round(index * slot + (slot - barWidth) / 2),
      y: round(value >= 0 ? baseline - length : baseline),
      width: round(barWidth),
      height: round(length),
    };
  });
  return { bars, baseline: round(baseline), slot: round(slot) };
}

/** 日付と、その日の値 (前の日の行が無ければ `null`)。 */
export interface DayValue {
  readonly day: string;
  readonly value: number | null;
}

/**
 * 日次の累計から 1 日ごとの増分を出す。行は古い順で渡す。
 *
 * 前の行が**ちょうど前日**のときだけ差を取る。Cron が止まった日をまたいで差を取ると、
 * 数日分の増加が 1 日に積まれて山に見えるため。
 */
export function dailyIncrements<T extends { readonly day: string }>(
  rows: readonly T[],
  pick: (row: T) => number,
  nextDay: (day: string) => string
): DayValue[] {
  return rows.slice(1).map((row, index) => {
    const previous = rows[index]!;
    return {
      day: row.day,
      value:
        nextDay(previous.day) === row.day ? pick(row) - pick(previous) : null,
    };
  });
}
