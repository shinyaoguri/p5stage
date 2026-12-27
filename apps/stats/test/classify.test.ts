/**
 * 計測を 1 軸ずつの区分に展開する (#824 / ADR 0126 決定 5)。
 *
 * 約束は、区分が 1 軸だけで組み合わせを作らないこと、地域・OS・端末を粗く丸めること、
 * 分からないものを `unknown` に落とすこと、月を JST で区切ること。
 */

import { STATS_SPEC_VERSION } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  bucketsFor,
  countryBucket,
  deviceBucket,
  isLikelyAutomated,
  jpRegionBucket,
  monthJst,
  osBucket,
} from "../src/classify";

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const SAFARI_IPAD =
  "Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const CHROME_ANDROID_PHONE =
  "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const CHROME_ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 16; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const CHROME_OS =
  "Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX_LINUX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0";

describe("国と地方", () => {
  it.each([
    ["JP", "JP"],
    ["US", "US"],
    ["XX", "unknown"],
    ["T1", "unknown"],
    ["jp", "unknown"],
    ["JPN", "unknown"],
    [undefined, "unknown"],
    [81, "unknown"],
  ])("country %s は %s", (country, expected) => {
    expect(countryBucket({ country })).toBe(expected);
  });

  it("47 都道府県はどれも 8 地方のどれか 1 つに入る", () => {
    const regions = new Set<string>();
    for (let code = 1; code <= 47; code++) {
      const region = jpRegionBucket({
        regionCode: String(code).padStart(2, "0"),
      });
      expect(region).not.toBe("unknown");
      regions.add(region);
    }
    expect(regions.size).toBe(8);
  });

  it.each([
    ["01", "hokkaido"],
    ["07", "tohoku"],
    ["13", "kanto"],
    ["JP-13", "kanto"],
    ["23", "chubu"],
    ["27", "kinki"],
    ["35", "chugoku"],
    ["39", "shikoku"],
    ["47", "kyushu"],
    ["00", "unknown"],
    ["48", "unknown"],
    ["TX", "unknown"],
    [undefined, "unknown"],
  ])("regionCode %s は %s", (regionCode, expected) => {
    expect(jpRegionBucket({ regionCode })).toBe(expected);
  });
});

describe("OS と端末", () => {
  it.each([
    [CHROME_WINDOWS, "windows", "desktop"],
    [SAFARI_MAC, "macos", "desktop"],
    [SAFARI_IPHONE, "ios", "mobile"],
    [SAFARI_IPAD, "ios", "tablet"],
    [CHROME_ANDROID_PHONE, "android", "mobile"],
    [CHROME_ANDROID_TABLET, "android", "tablet"],
    [CHROME_OS, "chromeos", "desktop"],
    [FIREFOX_LINUX, "linux", "desktop"],
    ["curl/8.0", "other", "unknown"],
    ["", "unknown", "unknown"],
  ])("%s", (ua, os, device) => {
    expect(osBucket(ua)).toBe(os);
    expect(deviceBucket(ua)).toBe(device);
  });

  it("自動の巡回を見分け、ふつうのブラウザは通す", () => {
    expect(isLikelyAutomated("Googlebot/2.1")).toBe(true);
    expect(isLikelyAutomated("Mozilla/5.0 HeadlessChrome/140.0")).toBe(true);
    expect(isLikelyAutomated(CHROME_WINDOWS)).toBe(false);
    expect(isLikelyAutomated(SAFARI_IPHONE)).toBe(false);
  });
});

describe("bucketsFor", () => {
  const view = { v: STATS_SPEC_VERSION, m: "view" } as const;

  it("view は総数・国・地方・OS・端末を 1 軸ずつ数える", () => {
    expect(
      bucketsFor(view, { country: "JP", regionCode: "13" }, SAFARI_IPHONE)
    ).toEqual([
      { version: 1, metric: "view", dimension: "total", bucket: "all" },
      { version: 1, metric: "view", dimension: "country", bucket: "JP" },
      { version: 1, metric: "view", dimension: "jp_region", bucket: "kanto" },
      { version: 1, metric: "view", dimension: "os", bucket: "ios" },
      { version: 1, metric: "view", dimension: "device", bucket: "mobile" },
    ]);
  });

  it("国外では地方を数えない", () => {
    const dims = bucketsFor(
      view,
      { country: "US", regionCode: "13" },
      CHROME_WINDOWS
    ).map((b) => b.dimension);
    expect(dims).toEqual(["total", "country", "os", "device"]);
  });

  it("区分はどれも 1 軸で、値に軸をまたぐ組み合わせを持たない", () => {
    const buckets = bucketsFor(
      view,
      { country: "JP", regionCode: "27" },
      CHROME_ANDROID_PHONE
    );
    expect(new Set(buckets.map((b) => b.dimension)).size).toBe(buckets.length);
    for (const b of buckets) expect(b.bucket).toMatch(/^[A-Za-z_]+$/);
  });

  it("制作過程の計測は総数だけを数える", () => {
    expect(
      bucketsFor(
        { v: STATS_SPEC_VERSION, m: "code", e: "used" },
        { country: "JP", regionCode: "13" },
        SAFARI_MAC
      )
    ).toEqual([
      { version: 1, metric: "code.used", dimension: "total", bucket: "all" },
    ]);
  });
});

describe("monthJst", () => {
  it.each([
    ["2026-12-31T14:59:59.999Z", "2026-12"],
    ["2026-12-31T15:00:00.000Z", "2027-01"],
    ["2027-02-28T15:00:00.000Z", "2027-03"],
  ])("%s は %s", (iso, month) => {
    expect(monthJst(new Date(iso))).toBe(month);
  });
});

describe("bucketsFor (ページ表示の要約)", () => {
  const s = {
    entry: "linked",
    code: "used",
    revision: "unused",
    moves: "none",
    work: "30",
    sourceCode: "5",
    past: "none",
    any: "30",
    lines: "50-99",
    files: "1",
    renderer: "2d",
    assets: "none",
    history: "2-9",
    origin: "remix",
    live: "no",
  } as const;
  const buckets = bucketsFor(
    { v: STATS_SPEC_VERSION, m: "page", s },
    { country: "JP" },
    "Mozilla/5.0"
  );

  it("開き方ごとに別の計測とし、国や端末とは結び付けない", () => {
    expect(new Set(buckets.map(({ metric }) => metric))).toEqual(
      new Set(["page.linked"])
    );
    expect(
      buckets.filter(({ dimension }) =>
        /country|region|os|device/.test(dimension)
      )
    ).toEqual([]);
  });

  it("掛け合わせるのは、特徴 1 つと操作 1 つまで", () => {
    const of = (dimension: string) =>
      buckets.find((entry) => entry.dimension === dimension)?.bucket;
    expect(of("feature.lines.code")).toBe("50-99/used");
    expect(of("feature.origin.revision")).toBe("remix/unused");
    expect(of("actions")).toBe("used/unused");
    expect(of("seconds.work")).toBe("30");
    // 総数・組み合わせ・遷移・時間 4 つと、特徴 7 つ × 操作 2 つ。
    expect(buckets).toHaveLength(7 + 14);
  });
});
