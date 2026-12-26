/**
 * 画面の文言の辞書 (#1310 / ADR 0971)。使う機能のそばに置き、英語を元に日本語の形を決める。
 *
 * 日本語に足りない文言・余分な文言・引数の違いは型検査で落ちる。文は辞書の中で 1 文にし、
 * 呼び出し側でつなげない (語順が言語で変わるため)。
 */

import type { Locale } from "./locale";

// 引数の型は、英語の側の関数の型をそのまま使う。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Message = string | ((...args: any[]) => string);

type Translated<M> = {
  readonly [K in keyof M]: M[K] extends (...args: infer A) => string
    ? (...args: A) => string
    : string;
};

export function defineMessages<M extends Record<string, Message>>(
  en: M,
  ja: Translated<M>
): (locale: Locale) => Translated<M> {
  return (locale) => (locale === "en" ? (en as unknown as Translated<M>) : ja);
}
