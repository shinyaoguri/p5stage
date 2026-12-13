/**
 * 運営用の Cloudflare Web Analytics のビーコンを、許したときだけ差し込む (#828 / ADR 0126)。
 *
 * サーバは `/` と `/explore` のクエリの無い表示で、トークンとポリシーの版があるときだけ
 * `[data-web-analytics]` にトークンを入れる (`WebAnalytics.astro`)。ここでは、サーバに
 * 見えないフラグメントと参照元を見て、読み込むかを決め直す (`webAnalyticsAllowed`)。
 * 読み込まないときはビーコンの配信元へも何も取りに行かない。
 */

import {
  WEB_ANALYTICS_SCRIPT_URL,
  webAnalyticsAllowed,
  webAnalyticsBeaconConfig,
  webAnalyticsToken,
} from "../../lib/analytics/web-analytics";

export function startWebAnalytics(): void {
  const host = document.querySelector<HTMLElement>("[data-web-analytics]");
  const token = webAnalyticsToken(host?.dataset.webAnalytics);
  if (token === null) return;
  if (
    !webAnalyticsAllowed({
      href: window.location.href,
      referrer: document.referrer,
    })
  ) {
    return;
  }
  const script = document.createElement("script");
  script.defer = true;
  script.src = WEB_ANALYTICS_SCRIPT_URL;
  // ビーコンの取得には参照元を付けない (送る中身はビーコン自身が決める)。
  script.referrerPolicy = "no-referrer";
  script.dataset.cfBeacon = webAnalyticsBeaconConfig(token);
  document.head.appendChild(script);
}
