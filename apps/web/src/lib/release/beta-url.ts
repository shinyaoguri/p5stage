import { environmentOrigins } from "@p5stage/shared";

/** Beta の同じ画面の URL。既に Beta にいるなら null。 */
export function betaUrl(href: string): string | null {
  const url = new URL(href);
  const beta = environmentOrigins("beta").PUBLIC_WEB_ORIGIN;
  if (url.origin === beta) return null;
  return beta + url.pathname + url.search;
}
