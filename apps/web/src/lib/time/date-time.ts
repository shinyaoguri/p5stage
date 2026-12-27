/**
 * 時刻の書式 (#230)。サーバとクライアントが同じ関数で描く。
 *
 * 一覧・作品ページの HTML は共有キャッシュに載る (`s-maxage=60` — ADR 0011) ので、
 * 閲覧者ごとのタイムゾーンをサーバで出し分けられない。そこでサーバは
 * `SERVER_TIME_ZONE` で描いた文字を `<time datetime="…">` に入れて配り、
 * クライアントが閲覧者のタイムゾーンで描き直す (`scripts/ui/local-time.ts`)。
 *
 * **両者の違いはタイムゾーンだけ**にしておく。そうすれば日本の閲覧者では描き直しても
 * 同じ文字になり、ちらつかない。JS が動かないときは JST の文字がそのまま残る
 * (利用者の大半を占める日本からは正しく見える)。
 */

import type { Locale } from "../i18n/locale";

/**
 * サーバが時刻を描くタイムゾーン。
 *
 * Workers の既定は UTC なので、渡し忘れると 9 時間ずれた時刻が出る (#230)。
 */
export const SERVER_TIME_ZONE = "Asia/Tokyo";

/**
 * 年月日と分まで。日本語は `2026/12/5 18:00`、英語は `Dec 5, 2026, 18:00` (月と日の順は国で
 * 違うので、英語は月を名前で書く)。
 */
const DATE_TIME_FORMATS = {
  ja: { tag: "ja-JP", month: "numeric" },
  en: { tag: "en-US", month: "short" },
} as const satisfies Record<Locale, { tag: string; month: string }>;

/** エポックミリ秒を、指定したタイムゾーンの壁時計で描く。 */
export function formatDateTime(
  epochMs: number,
  timeZone: string,
  locale: Locale,
  dateOnly = false
): string {
  const { tag, month } = DATE_TIME_FORMATS[locale];
  return new Date(epochMs).toLocaleString(tag, {
    year: "numeric",
    month,
    day: "numeric",
    ...(dateOnly
      ? {}
      : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    timeZone,
  });
}

/** 年と月 (JST)。例: `2026年12月`・`December 2026`。 */
export function formatMonth(epochMs: number, locale: Locale): string {
  return new Date(epochMs).toLocaleDateString(DATE_TIME_FORMATS[locale].tag, {
    year: "numeric",
    month: "long",
    timeZone: SERVER_TIME_ZONE,
  });
}

/**
 * `<time datetime>` の値 (ISO 8601) を、指定したタイムゾーンで描き直す。
 *
 * 読めない値なら null (書き換えずにサーバの文字を残す)。
 */
export function localizeDateTime(
  datetime: string,
  timeZone: string,
  locale: Locale,
  dateOnly = false
): string | null {
  const epochMs = Date.parse(datetime);
  if (Number.isNaN(epochMs)) return null;
  return formatDateTime(epochMs, timeZone, locale, dateOnly);
}
