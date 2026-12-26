/**
 * 開いているページの言語 (#1310 / ADR 0971)。サーバーが `<html>` に書いた値を読む。
 */

import { localePath, type Locale } from "../../lib/i18n/locale";

export function pageLocale(): Locale {
  // DOM の無い単体試験でも、文言を持つモジュールを読めるようにする。
  if (typeof document === "undefined") return "ja";
  return document.documentElement.lang === "en" ? "en" : "ja";
}

/**
 * API が返した理由のうち、このページにそのまま出せるもの。API の文は日本語だけなので、英語の
 * ページでは null を返し、呼び出し側の言葉を使わせる (`error` の符号ごとの英語は #1312)。
 */
export function apiMessage(body: unknown): string | null {
  const message = (body as { message?: unknown } | null)?.message;
  if (pageLocale() !== "ja") return null;
  return typeof message === "string" && message !== "" ? message : null;
}

/** サイトの画面へのパスを、開いているページと同じ言語のものにする。 */
export function pagePath(path: string): string {
  return localePath(document.documentElement.dataset.localeBase ?? "", path);
}
