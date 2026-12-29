/**
 * エディタのセーフモード (#491 / ADR 0073 決定 2)。`/edit?safe` は、本人の CSS もスクリプトも当てない。
 *
 * 判定はサーバ (CSP を広げるか) とブラウザ (当てるか) の両方で使う。
 */

const SAFE_PARAM = "safe";

export function isSafeMode(search: string): boolean {
  return new URLSearchParams(search).has(SAFE_PARAM);
}

/** 今の URL の、セーフモードを入れるか外した版。開いている作品や下書きの指定は残す。 */
export function safeModeUrl(href: string, safe: boolean): string {
  const url = new URL(href);
  if (safe) url.searchParams.set(SAFE_PARAM, "");
  else url.searchParams.delete(SAFE_PARAM);
  return url.href;
}
