/**
 * 管理画面の数字の見せ方 (ADR 0025)。
 */

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** バイト数を 1024 進の短い表記にする (`1.5 MB`)。 */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** 割合を百分率の表記にする。分母が 0 以下なら「—」。 */
export function formatPercent(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${((part / whole) * 100).toFixed(1)}%`;
}

/**
 * 件数表の濃淡 (0–1)。最大の升を 1 とする。
 *
 * 0 件の升は必ず 0 にする (「少ない」と「無い」を見分けられるように)。
 */
export function intensity(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(1, value / max);
}
