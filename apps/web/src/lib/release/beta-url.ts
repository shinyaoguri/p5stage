import { environmentOrigins } from "@p5stage/shared";

import { localePath } from "../i18n/locale";
import { BETA_OPEN } from "./beta-open";

/**
 * Beta の同じ画面の URL。既に Beta にいるか、Beta を開放していなければ null。
 *
 * サーバの `Astro.url` は言語の頭 (`/ja`) を外してあるので、`localeBase` を渡して付け直す。
 */
export function betaUrl(
  href: string,
  localeBase = "",
  open = BETA_OPEN
): string | null {
  const url = new URL(href);
  const beta = environmentOrigins("beta").PUBLIC_WEB_ORIGIN;
  if (!open || url.origin === beta) return null;
  return beta + localePath(localeBase, url.pathname) + url.search;
}
