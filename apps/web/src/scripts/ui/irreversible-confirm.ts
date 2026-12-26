/**
 * 消すと同じ画面からは元に戻せない操作の問い (#1235 / ADR 1214)。
 *
 * Beta は本番と同じデータを扱うので、API が受け付けない (`lib/release/beta-writes.ts`)。確かめてから
 * 断るのではなく、最初から Beta でできないことを言い、本番の同じ画面を開けるようにする。
 */

import { siteMessages } from "../../lib/i18n/site";
import { environmentOrigins } from "@p5stage/shared";

import { pageLocale } from "./page-locale";
import { askConfirm, type ConfirmOptions } from "./confirm-dialog";

const t = siteMessages(pageLocale());

/** Beta の画面の URL から、本番の同じ画面の URL を作る。Beta でなければ null。 */
export function productionUrlFromBeta(href: string): string | null {
  const url = new URL(href);
  if (url.origin !== environmentOrigins("beta").PUBLIC_WEB_ORIGIN) return null;
  return (
    environmentOrigins("production").PUBLIC_WEB_ORIGIN +
    url.pathname +
    url.search +
    url.hash
  );
}

/** Beta で出す案内。元の問いの答え (「削除する」など) を見出しに使う。 */
export function productionOnlyConfirm(confirmLabel: string): ConfirmOptions {
  return {
    title: t.notInBeta(confirmLabel),
    body: t.notInBetaNote,
    confirmLabel: t.openProduction,
    cancelLabel: t.close,
  };
}

/**
 * `askConfirm` と同じ問いを出す。Beta では代わりに案内を出し、進めない (false)。
 *
 * 本番は新しいタブで開く。Beta のタブに、まだ保存していない変更があるかもしれないため。
 */
export async function askIrreversible(
  options: ConfirmOptions
): Promise<boolean> {
  const production = productionUrlFromBeta(location.href);
  if (production === null) return askConfirm(options);
  if (await askConfirm(productionOnlyConfirm(options.confirmLabel)))
    window.open(production, "_blank", "noopener");
  return false;
}
