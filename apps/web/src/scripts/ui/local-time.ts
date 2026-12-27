/**
 * サーバが JST で描いた時刻を、閲覧者のタイムゾーンで描き直す (#230)。
 *
 * 書き換えるのは `data-local-time` 属性が付いた `<time>` だけ (属性は
 * `components/LocalTime.astro` が付ける)。書式は `lib/time/date-time.ts` が
 * サーバと共有していて、違うのはタイムゾーンだけ。日本の閲覧者では同じ文字になるので
 * DOM に触らない (ちらつかない)。
 */

import { localizeDateTime } from "../../lib/time/date-time";

import { pageLocale } from "./page-locale";

/** 描き直す対象のセレクタ。 */
export const LOCAL_TIME_SELECTOR = "time[data-local-time]";

/** 閲覧者のタイムゾーン (ブラウザの設定)。 */
function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * `root` の中のその属性が付いた `<time>` を描き直す。
 *
 * 後から足した要素 (無限スクロールで読み込んだカード) は、足した側がその要素を
 * 渡して呼び直す。
 */
export function localizeTimes(
  root: Pick<ParentNode, "querySelectorAll">,
  timeZone: string = viewerTimeZone()
): void {
  for (const time of root.querySelectorAll<HTMLTimeElement>(
    LOCAL_TIME_SELECTOR
  )) {
    const text = localizeDateTime(
      time.dateTime,
      timeZone,
      pageLocale(),
      time.dataset.localTime === "date"
    );
    if (text === null || time.textContent === text) continue;
    time.textContent = text;
  }
}
