/**
 * 画面の言語と URL (#1310 / ADR 0971)。
 *
 * 何も付かない URL が英語、`/ja/` の下が日本語。ページの実装は 1 つで、Worker の入口が `/ja` を外した
 * URL で描かせる (`routing.ts`)。ページは `Astro.locals.locale` で文言を選び、リンクには外したままのパスを書く
 * (`/ja/` のページでは、入口が HTML のリンクと転送先に付ける)。ブラウザで組むリンクだけは
 * `scripts/ui/page-locale.ts` の `pagePath` を通す。
 *
 * 英語をまだ提供していない環境では、何も付かない URL が日本語で、`/ja/` は無い (`lib/release/`)。
 */

import { ASSET_ROUTE_PREFIX, THUMBNAIL_ROUTE_PREFIX } from "@p5stage/shared";

export const LOCALES = ["en", "ja"] as const;
export type Locale = (typeof LOCALES)[number];

/** 要求の言語と、その言語のパスの頭に付くもの。 */
export interface PageLocale {
  readonly locale: Locale;
  readonly base: string;
}

/** 言語ごとの、パスの頭に付くもの (両方の言語を提供しているとき)。 */
export const LOCALE_BASES: Record<Locale, string> = { en: "", ja: "/ja" };

/** 言語を持たないパス。画面ではないもの (API・画像・組み込みのファイル)。 */
const NEUTRAL_PREFIXES = [
  "/api/",
  "/_astro/",
  "/cast/",
  "/licenses/",
  ASSET_ROUTE_PREFIX,
  THUMBNAIL_ROUTE_PREFIX,
];

/** 言語を持つパス (= サイトの画面) か。 */
export function hasLocale(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  if (NEUTRAL_PREFIXES.some((prefix) => `${pathname}/`.startsWith(prefix)))
    return false;
  // robots.txt・favicon.svg・llms.txt など、根に置いたファイル。
  return !/^\/[^/@]+\.[a-z]+$/.test(pathname);
}

/** `/ja` を外したパスと、そこから分かる言語。画面でないものに付いていれば null。 */
export function splitLocale(
  pathname: string
): (PageLocale & { readonly pathname: string }) | null {
  const base = LOCALE_BASES.ja;
  if (pathname !== base && !pathname.startsWith(`${base}/`))
    return { locale: "en", base: LOCALE_BASES.en, pathname };
  const rest = pathname.slice(base.length) || "/";
  return hasLocale(rest) ? { locale: "ja", base, pathname: rest } : null;
}

/** サイトの画面へのパスに、言語の頭を付ける。画面以外と、もう付いているものはそのまま返す。 */
export function localePath(base: string, path: string): string {
  if (base === "" || !hasLocale(path)) return path;
  const localized =
    path.startsWith(base) && /^(?:$|[/?#])/.test(path.slice(base.length));
  return localized ? path : `${base}${path}`;
}
