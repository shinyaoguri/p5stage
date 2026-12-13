/**
 * E2E で入れる運営用の Web Analytics の設定 (#828 / ADR 0126)。
 *
 * 本番の `wrangler.jsonc` のトークンは空 (運営者が入れる)。E2E は `--var` でここの値を入れて、
 * `/` と `/explore` に載ることを確かめる (`playwright.config.ts`)。`--var` の値なので空白と `:` は
 * 使わない。
 */

/** サイトのトークン (`apps/web/src/lib/analytics/web-analytics.ts` の形に合うダミー)。 */
export const E2E_WEB_ANALYTICS_TOKEN = "e2e0web0analytics0token";

/** ビーコンの配信元 (`WEB_ANALYTICS_SCRIPT_URL` と組)。 */
export const WEB_ANALYTICS_SCRIPT_URL =
  "https://static.cloudflareinsights.com/beacon.min.js";

/** ビーコンの送信先 (`WEB_ANALYTICS_SEND_ORIGIN` と組)。 */
export const WEB_ANALYTICS_SEND_ORIGIN = "https://cloudflareinsights.com";

/** E2E のブラウザでは名前を引けなくするホスト (どのテストからも外へ出さない)。 */
export const WEB_ANALYTICS_HOSTS = [
  new URL(WEB_ANALYTICS_SCRIPT_URL).hostname,
  new URL(WEB_ANALYTICS_SEND_ORIGIN).hostname,
];
