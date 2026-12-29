/** お知らせの右端に出す、短い時刻の言葉 (#1561)。 */

import type { Locale } from "../i18n/locale";
import { noticeMessages } from "../i18n/notices";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** その端末の暦での日付の番号。「昨日」を 24 時間ではなく日付で数える。 */
function dayNumber(epochMs: number): number {
  const date = new Date(epochMs);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}

/** できごとからの時間。例: `3 分前`・`昨日`、英語は `3m ago`・`yesterday`。 */
export function timeSince(at: number, now: number, locale: Locale): string {
  const format = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: locale === "en" ? "narrow" : "long",
  });
  // 端末の時計が遅れていても、先のことのようには言わない。
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return format.format(0, "second");
  if (elapsed < HOUR)
    return format.format(-Math.floor(elapsed / MINUTE), "minute");
  if (elapsed < DAY) return format.format(-Math.floor(elapsed / HOUR), "hour");
  return format.format(dayNumber(at) - dayNumber(now), "day");
}

/** 締切までの残り。長めに言わないよう切り捨てる。 */
export function timeLeft(
  deadlineAt: number,
  now: number,
  locale: Locale
): string {
  const t = noticeMessages(locale);
  const left = Math.max(0, deadlineAt - now);
  return left < HOUR
    ? t.minutesLeft(Math.max(1, Math.floor(left / MINUTE)))
    : t.hoursLeft(Math.floor(left / HOUR));
}
