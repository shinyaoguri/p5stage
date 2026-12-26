/**
 * ランナーが作者に見せる文の言語 (#1312 / ADR 0971)。
 *
 * 本体が開いている画面の言語を URL のフラグメント (`/runner/#en`) で渡す。フラグメントはサーバに
 * 届かないので、配信もキャッシュも言語で分かれない。渡さない古い本体では日本語。
 */

import type { LocalizedLanguage } from "@p5stage/shared";

export function runnerLanguage(hash: string): LocalizedLanguage {
  return hash === "#en" ? "en" : "ja";
}
