/**
 * 1 件の計測を、1 軸ずつの区分に展開する (#824 / ADR 0126 決定 5)。
 *
 * 受け口だけが持つ純ロジック。地域は Cloudflare が付ける `request.cf` から、OS と端末は
 * User-Agent から**粗く**分ける。User-Agent の原文・IP・時刻は返り値に残さない。
 * 1 つの区分は 1 軸だけで、国 × OS のような組み合わせは作らない (少数の組み合わせから
 * 個人に辿られないように)。表示の要約だけは、作品の特徴 1 つと操作 1 つを掛け合わせる。
 */

import {
  STATS_FEATURES,
  type StatsEvent,
  type StatsPage,
} from "@p5stage/shared";

/** 1 つの区分。受け口はこの単位で +1 する。 */
export interface StatsBucket {
  /** 計測定義の版 (`STATS_SPEC_VERSION`)。 */
  readonly version: number;
  /** `view`、`page.plain` のような表示の要約、`code.available` のような計測と段階の組。 */
  readonly metric: string;
  /** 区分の軸。 */
  readonly dimension: string;
  /** 軸の中の値。分からないものは `unknown`。 */
  readonly bucket: string;
}

/** `request.cf` のうち、ここで読む値。 */
export interface StatsGeo {
  readonly country?: unknown;
  readonly regionCode?: unknown;
  readonly isEUCountry?: unknown;
}

export const UNKNOWN = "unknown";

/** 日本の都道府県コード (JIS X 0401) を 8 地方に丸める。 */
const JP_REGIONS: readonly (readonly [string, readonly number[]])[] = [
  ["hokkaido", [1]],
  ["tohoku", [2, 3, 4, 5, 6, 7]],
  ["kanto", [8, 9, 10, 11, 12, 13, 14]],
  ["chubu", [15, 16, 17, 18, 19, 20, 21, 22, 23]],
  ["kinki", [24, 25, 26, 27, 28, 29, 30]],
  ["chugoku", [31, 32, 33, 34, 35]],
  ["shikoku", [36, 37, 38, 39]],
  ["kyushu", [40, 41, 42, 43, 44, 45, 46, 47]],
];

/** 国。2 文字の国コードだけを受け、不明 (`XX`) と Tor (`T1`) は `unknown`。 */
export function countryBucket(geo: StatsGeo): string {
  const country = geo.country;
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) {
    return UNKNOWN;
  }
  return country === "XX" || country === "T1" ? UNKNOWN : country;
}

/**
 * 日本の地方。`regionCode` は ISO 3166-2 の都道府県の番号 (`"13"`。`"JP-13"` の形も受ける)。
 * 国内でないときは使わない (呼び手が国で絞る)。
 */
export function jpRegionBucket(geo: StatsGeo): string {
  const code = geo.regionCode;
  if (typeof code !== "string") return UNKNOWN;
  const match = /^(?:JP-)?(\d{2})$/.exec(code);
  if (!match) return UNKNOWN;
  const prefecture = Number(match[1]);
  const region = JP_REGIONS.find(([, codes]) => codes.includes(prefecture));
  return region ? region[0] : UNKNOWN;
}

/** OS の系統。iPadOS は Mac を名乗るので macos に入る (粗い分類として受け入れる)。 */
export function osBucket(userAgent: string): string {
  if (userAgent === "") return UNKNOWN;
  if (/Windows/.test(userAgent)) return "windows";
  if (/iPhone|iPad|iPod/.test(userAgent)) return "ios";
  if (/Android/.test(userAgent)) return "android";
  if (/CrOS/.test(userAgent)) return "chromeos";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "macos";
  if (/Linux|X11/.test(userAgent)) return "linux";
  return "other";
}

/** 端末の種別。 */
export function deviceBucket(userAgent: string): string {
  if (userAgent === "") return UNKNOWN;
  if (/iPad|Tablet/.test(userAgent)) return "tablet";
  if (/Android/.test(userAgent) && !/Mobile/.test(userAgent)) return "tablet";
  if (/Mobi|iPhone|iPod|Android/.test(userAgent)) return "mobile";
  if (/Windows|Macintosh|CrOS|Linux|X11/.test(userAgent)) return "desktop";
  return UNKNOWN;
}

/** 自動の巡回は数えない (送る側も絞るが、受け口でも落とす)。 */
export function isLikelyAutomated(userAgent: string): boolean {
  return /bot|crawl|spider|slurp|headless|lighthouse/i.test(userAgent);
}

/** 計測と段階を 1 つの名前にする。 */
export function metricName(event: StatsEvent): string {
  if (event.m === "view") return "view";
  // 開き方で分母が違うので、別の計測として数える。
  if (event.m === "page") return `page.${event.s.entry}`;
  return `${event.m}.${event.e}`;
}

/** 表示の要約を区分にする。掛け合わせるのは、特徴 1 つと操作 1 つまで (ADR 0815 決定 2)。 */
function pageBuckets(page: StatsPage): [dimension: string, bucket: string][] {
  const buckets: [string, string][] = [
    ["actions", `${page.code}/${page.revision}`],
    ["moves", page.moves],
    ["seconds.work", page.work],
    ["seconds.code", page.sourceCode],
    ["seconds.past", page.past],
    ["seconds.any", page.any],
  ];
  for (const feature of Object.keys(
    STATS_FEATURES
  ) as (keyof typeof STATS_FEATURES)[]) {
    for (const action of ["code", "revision"] as const) {
      buckets.push([
        `feature.${feature}.${action}`,
        `${page[feature]}/${page[action]}`,
      ]);
    }
  }
  return buckets;
}

/**
 * 1 件を区分の列に展開する。`page` は `pageBuckets`、`view` は総数・国・(日本なら) 地方・OS・端末、制作過程の計測は
 * 総数だけ (分母どうしの比を見るのに足り、区分を増やすほど少数の区分が生まれる)。
 */
export function bucketsFor(
  event: StatsEvent,
  geo: StatsGeo,
  userAgent: string
): StatsBucket[] {
  const base = { version: event.v, metric: metricName(event) };
  const buckets: StatsBucket[] = [
    { ...base, dimension: "total", bucket: "all" },
  ];
  if (event.m === "page") {
    for (const [dimension, bucket] of pageBuckets(event.s)) {
      buckets.push({ ...base, dimension, bucket });
    }
    return buckets;
  }
  if (event.m !== "view") return buckets;
  const country = countryBucket(geo);
  buckets.push({ ...base, dimension: "country", bucket: country });
  if (country === "JP") {
    buckets.push({
      ...base,
      dimension: "jp_region",
      bucket: jpRegionBucket(geo),
    });
  }
  buckets.push({ ...base, dimension: "os", bucket: osBucket(userAgent) });
  buckets.push({
    ...base,
    dimension: "device",
    bucket: deviceBucket(userAgent),
  });
  return buckets;
}

/** JST の月 (`YYYY-MM`)。月の区切りは日本時間で数える。 */
export function monthJst(now: Date): string {
  return dayJst(now).slice(0, 7);
}

/** JST の日 (`YYYY-MM-DD`)。 */
export function dayJst(now: Date): string {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return jst.toISOString().slice(0, 10);
}
