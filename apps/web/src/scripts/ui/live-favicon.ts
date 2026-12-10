/**
 * ライブ中のエディタのタブのアイコン (#556 / ADR 0080 の追記)。
 *
 * ライブ中 (作者の接続が `connected`) の間だけ、タブのアイコンをライブの色の判子
 * (`public/favicon-live.svg`) に差し替える。授業などでタブを何枚も開いていても、
 * ライブで開発中のエディタをタブの列から見分けられる。
 *
 * 操作列の印 (`broadcast-indicator.ts`) と同じ状態から決めるが、**目立たせるのは
 * 繋がっている間だけ**。繋いでいる途中・断られた・ライブにならない作品では通常の
 * アイコンに戻す (印が薄くなる / 消えるのと揃える)。
 *
 * 通常のアイコンの URL はページの `<link rel="icon">` (BaseLayout.astro) が最初に
 * 持っていた値を覚えて戻す。ここに書き写さない。
 */

import type { AuthorPresenceState } from "../sketch/author-presence";

/** ライブ中のタブのアイコン。 */
export const LIVE_FAVICON_HREF = "/favicon-live.svg";

/** その状態でライブの色のアイコンにするか。 */
export function showsLiveFavicon(state: AuthorPresenceState): boolean {
  return state === "connected";
}

export class LiveFavicon {
  readonly #link: HTMLLinkElement | null;
  readonly #defaultHref: string | null;

  constructor(root: Document = document) {
    this.#link = root.querySelector<HTMLLinkElement>('link[rel="icon"]');
    this.#defaultHref = this.#link?.getAttribute("href") ?? null;
  }

  render(state: AuthorPresenceState): void {
    if (this.#link === null || this.#defaultHref === null) return;
    const href = showsLiveFavicon(state)
      ? LIVE_FAVICON_HREF
      : this.#defaultHref;
    // 同じ値を入れ直すとブラウザが読み直すことがあるので、変わるときだけ書く。
    if (this.#link.getAttribute("href") !== href) {
      this.#link.setAttribute("href", href);
    }
  }
}
