/**
 * 全ページ共通の明暗の取得と通知 (ADR 0070・#969)。
 * 選択欄がないページでもアイコンを更新するので、操作部品には依存しない。
 */
import {
  COLOR_SCHEME_CHANGE_EVENT,
  resolveColorScheme,
  resolveColorSchemeChoice,
  type ResolvedColorScheme,
} from "../../lib/color-scheme";

const LIGHT_QUERY = "(prefers-color-scheme: light)";

/** 保存できないときも、今のページに適用した明暗を使う。 */
export function currentColorScheme(): ResolvedColorScheme {
  return resolveColorScheme(
    resolveColorSchemeChoice(document.documentElement.dataset.scheme ?? null),
    window.matchMedia(LIGHT_QUERY).matches
  );
}

export function announceColorScheme(): void {
  window.dispatchEvent(
    new CustomEvent<ResolvedColorScheme>(COLOR_SCHEME_CHANGE_EVENT, {
      detail: currentColorScheme(),
    })
  );
}

export function watchSystemColorScheme(): void {
  window.matchMedia(LIGHT_QUERY).addEventListener("change", () => {
    if (!document.documentElement.hasAttribute("data-scheme")) {
      announceColorScheme();
    }
  });
}
