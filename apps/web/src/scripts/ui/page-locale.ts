/**
 * 開いているページの言語 (#1310 / ADR 0971)。サーバーが `<html>` に書いた値を読む。
 */

import { localePath, type Locale } from "../../lib/i18n/locale";

export function pageLocale(): Locale {
  return document.documentElement.lang === "en" ? "en" : "ja";
}

/** サイトの画面へのパスを、開いているページと同じ言語のものにする。 */
export function pagePath(path: string): string {
  return localePath(document.documentElement.dataset.localeBase ?? "", path);
}
