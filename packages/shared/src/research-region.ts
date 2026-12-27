/**
 * 研究用の記録を集めてよい接続元か (ADR 0815 決定 1)。EU・EEA と、国の分からない接続からは集めない。
 *
 * 判定に使うのは Cloudflare が付ける `request.cf` だけで、値は残さない。本体の API と受け口
 * (`apps/stats`) が同じ関数を使う。
 */

/** `request.cf` のうち、ここで読む値。 */
export interface RegionSignals {
  readonly country?: unknown;
  readonly isEUCountry?: unknown;
}

/** EU の加盟国、EEA の 3 か国 (IS・LI・NO)、EU 法の及ぶ別の国コードの地域 (AX・GF・GP・MF・MQ・RE・YT)。 */
const EXCLUDED: ReadonlySet<string> = new Set(
  (
    "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE " +
    "IS LI NO AX GF GP MF MQ RE YT"
  ).split(" ")
);

export function isResearchRegion(signals: RegionSignals | undefined): boolean {
  const country = signals?.country;
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) return false;
  // `XX` は国が分からない接続 (Tor の `T1` は上の形で落ちる)。
  if (country === "XX" || signals?.isEUCountry === "1") return false;
  return !EXCLUDED.has(country);
}
