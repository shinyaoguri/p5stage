/**
 * 運営用の Cloudflare Web Analytics を読み込むかの判定 (#828 / ADR 0126 決定 1・2・8)。
 *
 * 全ページへの自動挿入は使わず、本番の `/` と `/explore` の通常表示にだけ手で読み込む。
 * DOM・env には触らない純ロジック (値は呼び出し側が渡す)。ここで決めること:
 *
 * - **読み込みの準備をするか (サーバ)**: 対象のパスでクエリが無く、サイトのトークンが
 *   設定され、プライバシーポリシーの版が `null` でないときだけ (`webAnalyticsPageToken`)。
 *   準備しないページはトークンを持たず、CSP にもビーコンの配信元と送信先を足さない
 * - **読み込むか (ブラウザ)**: クエリ・フラグメントが付いていない、参照元に許可外の
 *   パスや値が無い (`webAnalyticsAllowed`)。フラグメントと参照元はブラウザにしか
 *   見えないので、サーバの判定の後にもう一度ここで絞る
 *
 * 研究用の統計 (`lib/stats/research.ts`) とは別系統で、突合しない (ADR 0126 決定 1)。
 * 停止の仕組みは持たない (公表で扱う — 決定 2)。
 */

import { splitLocale } from "../i18n/locale";

/** 読み込むページのパス。ここに無いページには載せない (ADR 0126 決定 2)。 */
export const WEB_ANALYTICS_PATHS: readonly string[] = ["/", "/explore"];

/** ブラウザから見たパスが対象か。日本語の画面 (`/ja/`・`/ja/explore`) も同じページとして扱う。 */
function isAnalyticsPath(pathname: string): boolean {
  const page = splitLocale(pathname);
  return page !== null && WEB_ANALYTICS_PATHS.includes(page.pathname);
}

/** ビーコンの配信元 (CSP の `script-src` に足す)。 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN =
  "https://static.cloudflareinsights.com";
export const WEB_ANALYTICS_SCRIPT_URL = `${WEB_ANALYTICS_SCRIPT_ORIGIN}/beacon.min.js`;

/** ビーコンの送信先 (CSP の `connect-src` に足す)。 */
export const WEB_ANALYTICS_SEND_ORIGIN = "https://cloudflareinsights.com";

/**
 * サイトのトークンの形。Cloudflare が発行するのは 16 進 32 桁だが、形が変わっても
 * 止まらないよう英数と `-` `_` に留める。HTML の属性と JSON に入れる値なので、
 * それ以外の文字は通さない。
 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** 設定のトークンを正規化する。空・形が違えば `null` (読み込まない)。 */
export function webAnalyticsToken(raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  return TOKEN_PATTERN.test(value) ? value : null;
}

/** URL の文字列にクエリかフラグメントの印があるか (空の `?` や `#` も含める)。 */
function hasQueryOrFragment(href: string): boolean {
  return href.includes("?") || href.includes("#");
}

/**
 * ページに渡すトークン。読み込まないページ・設定では `null`。
 *
 * - 対象のパス (`/` と `/explore`) だけ。末尾に `/` を足した形なども含めて、完全一致
 * - クエリが付いていない (`?sort=live` や `?before=` の一覧は対象外)
 * - プライバシーポリシーの版が `null` の間は読み込まない (ADR 0126 決定 8)
 */
export function webAnalyticsPageToken(input: {
  url: URL;
  token: string | undefined;
  privacyVersion: string | null;
}): string | null {
  const { url, privacyVersion } = input;
  if (privacyVersion === null) return null;
  if (!WEB_ANALYTICS_PATHS.includes(url.pathname)) return null;
  if (url.search !== "" || url.username !== "" || url.password !== "") {
    return null;
  }
  return webAnalyticsToken(input.token);
}

/**
 * 参照元が許可した形か。
 *
 * - 空 (直接開いた・参照元を送らない設定) は許す。送られる値が無い
 * - 同じオリジンなら、対象のパスでクエリ・フラグメントが無いときだけ
 *   (招待・限定公開・作品の個別 URL・検索などから移った直後は読み込まない)
 * - 本体と同じホスト名か、その下のホスト (作品ごとの実行オリジン `s-<鍵>`・cast・配信など)
 *   からは読み込まない。ホスト名そのものに鍵が入りうる
 * - 外のサイトは、オリジンだけ (パスが `/` でクエリ・フラグメントが無い) のときだけ。
 *   パスまで送ってくるサイトの値は、何が入っているか分からないので外す
 */
export function webAnalyticsReferrerAllowed(
  referrer: string,
  page: URL
): boolean {
  if (referrer === "") return true;
  let from: URL;
  try {
    from = new URL(referrer);
  } catch {
    return false;
  }
  if (hasQueryOrFragment(referrer)) return false;
  if (from.username !== "" || from.password !== "") return false;
  if (from.origin === page.origin) {
    return isAnalyticsPath(from.pathname);
  }
  const host = page.hostname;
  if (from.hostname === host || from.hostname.endsWith(`.${host}`)) {
    return false;
  }
  return from.pathname === "/";
}

/**
 * ブラウザで読み込んでよいか。今の URL が対象のパスでクエリ・フラグメントが無く、参照元が
 * 許可した形のときだけ。分からないとき (読めない URL) は読み込まない。
 */
export function webAnalyticsAllowed(input: {
  href: string;
  referrer: string;
}): boolean {
  let page: URL;
  try {
    page = new URL(input.href);
  } catch {
    return false;
  }
  if (hasQueryOrFragment(input.href)) return false;
  if (page.username !== "" || page.password !== "") return false;
  if (!isAnalyticsPath(page.pathname)) return false;
  return webAnalyticsReferrerAllowed(input.referrer, page);
}

/**
 * ビーコンの `data-cf-beacon` に入れる設定。`spa: false` で、履歴の書き換え
 * (`pushState`) を追って別の URL を送らないようにする。
 */
export function webAnalyticsBeaconConfig(token: string): string {
  return JSON.stringify({ token, spa: false });
}
