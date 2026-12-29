import { environmentOrigins } from "@p5stage/shared";

import { localePath } from "../i18n/locale";

/**
 * Beta の同じ画面の URL。既に Beta にいるなら null。
 *
 * サーバの `Astro.url` は言語の頭 (`/ja`) を外してあるので、`localeBase` を渡して付け直す。
 */
export function betaUrl(href: string, localeBase = ""): string | null {
  const url = new URL(href);
  const beta = environmentOrigins("beta").PUBLIC_WEB_ORIGIN;
  if (url.origin === beta) return null;
  return beta + localePath(localeBase, url.pathname) + url.search;
}
