/**
 * 開いているページの言語 (#1310 / ADR 0971)。サーバーが `<html>` に書いた値を読む。
 */

import { apiErrorInEnglish } from "../../lib/i18n/api-errors";
import { localePath, type Locale } from "../../lib/i18n/locale";

export function pageLocale(): Locale {
  // DOM の無い単体試験でも、文言を持つモジュールを読めるようにする。
  if (typeof document === "undefined") return "ja";
  return document.documentElement.lang === "en" ? "en" : "ja";
}

/**
 * API が返した失敗の理由を、このページの言語で。応答の文は日本語なので、英語のページでは符号
 * (`error`) から選ぶ。言えることが無ければ null (呼び出し側が、していたことに合わせた文を出す)。
 */
export function apiMessage(body: unknown): string | null {
  const failure = body as { error?: unknown; message?: unknown } | null;
  if (pageLocale() === "en") return apiErrorInEnglish(failure?.error);
  const message = failure?.message;
  return typeof message === "string" && message !== "" ? message : null;
}

/** サイトの画面へのパスを、開いているページと同じ言語のものにする。 */
export function pagePath(path: string): string {
  return localePath(document.documentElement.dataset.localeBase ?? "", path);
}
