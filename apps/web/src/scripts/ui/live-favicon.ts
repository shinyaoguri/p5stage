/**
 * タブの判子 (#556・#969 / ADR 0080)。テーマ変更とライブの開始・終了のどちらでも
 * 現在の組み合わせで選び直す。ライブを始めたときの明暗は終了時と同じとは限らない。
 */
import type { ResolvedColorScheme } from "../../lib/color-scheme";
import { currentColorScheme } from "./page-color-scheme";
import type { AuthorPresenceState } from "../sketch/author-presence";

const ICONS = {
  dark: { normal: "/favicon.svg", live: "/favicon-live.svg" },
  light: { normal: "/favicon-light.svg", live: "/favicon-live-light.svg" },
};

/** 操作列の印と同じく、接続中だけライブの色にする。 */
export function showsLiveFavicon(state: AuthorPresenceState): boolean {
  return state === "connected";
}

export function faviconHref(
  scheme: ResolvedColorScheme,
  state: AuthorPresenceState
): string {
  const icons = ICONS[scheme];
  return showsLiveFavicon(state) ? icons.live : icons.normal;
}

// タブごとに 1 つ。エディタ以外では常に通常色。
let presence: AuthorPresenceState = "off";

export function renderFavicon(state: AuthorPresenceState = presence): void {
  presence = state;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const href = faviconHref(currentColorScheme(), state);
  // 同じ値を入れ直すとブラウザが読み直すことがある。
  if (link && link.getAttribute("href") !== href) {
    link.setAttribute("href", href);
  }
}
