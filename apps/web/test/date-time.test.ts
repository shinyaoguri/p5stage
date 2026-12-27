/**
 * 時刻の書式 (#230)。
 *
 * サーバ (Workers = UTC) は `SERVER_TIME_ZONE` で、クライアントは閲覧者の
 * タイムゾーンで、**同じ関数**を通して描く。ここで見るのは 3 つ。
 *
 * - サーバが UTC に引きずられず JST の壁時計で描くこと (#230 の不具合そのもの)
 * - 閲覧者のタイムゾーンを渡せばその壁時計になり、日付・年の変わり目もずれないこと
 * - 日本の閲覧者が描き直しても、サーバの文字と**同じ**になること (ちらつかない)
 *
 * 期待値は「その地域の人が時計で読む値」を手で書く。実装と同じ `toLocaleString` で
 * 組み立てると、タイムゾーンを渡し忘れても通ってしまう。
 */

import { describe, expect, it } from "vitest";

import {
  formatDateTime,
  localizeDateTime,
  SERVER_TIME_ZONE,
} from "../src/lib/time/date-time";

/** 2026-12-05 09:00 UTC = 18:00 JST (#230 で「09:00」と出た時刻)。 */
const EVENING_JST = Date.UTC(2026, 11, 5, 9, 0);

describe("formatDateTime", () => {
  it("英語では月を名前で書き、24 時間で出す", () => {
    expect(formatDateTime(EVENING_JST, SERVER_TIME_ZONE, "en")).toBe(
      "Dec 5, 2026, 18:00"
    );
    expect(
      localizeDateTime(new Date(EVENING_JST).toISOString(), "UTC", "en")
    ).toBe("Dec 5, 2026, 09:00");
  });

  it("サーバは JST の壁時計で描く (UTC の 09:00 は 18:00)", () => {
    expect(formatDateTime(EVENING_JST, SERVER_TIME_ZONE, "ja")).toBe(
      "2026/12/5 18:00"
    );
  });

  it("別のタイムゾーンを渡せばその壁時計になる", () => {
    expect(formatDateTime(EVENING_JST, "UTC", "ja")).toBe("2026/12/5 09:00");
    // 12 月の New York は UTC-5 (冬時間)。
    expect(formatDateTime(EVENING_JST, "America/New_York", "ja")).toBe(
      "2026/12/5 04:00"
    );
  });

  it("日付の変わり目: UTC で前日の夜は、JST では翌日になる", () => {
    // 2026-12-04 15:30 UTC = 2026-12-05 00:30 JST
    const instant = Date.UTC(2026, 11, 4, 15, 30);
    expect(formatDateTime(instant, SERVER_TIME_ZONE, "ja")).toBe(
      "2026/12/5 00:30"
    );
    expect(formatDateTime(instant, "UTC", "ja")).toBe("2026/12/4 15:30");
  });

  it("年の変わり目: JST の元日 0 時は、New York ではまだ大晦日", () => {
    // 2026-12-31 15:00 UTC = 2027-01-01 00:00 JST = 2026-12-31 10:00 EST
    const instant = Date.UTC(2026, 11, 31, 15, 0);
    expect(formatDateTime(instant, SERVER_TIME_ZONE, "ja")).toBe(
      "2027/1/1 00:00"
    );
    expect(formatDateTime(instant, "America/New_York", "ja")).toBe(
      "2026/12/31 10:00"
    );
  });

  it("夏時間の New York は UTC-4 (同じ JST の時刻でも冬と 1 時間ずれる)", () => {
    // 2026-07-01 09:00 UTC = 18:00 JST = 05:00 EDT
    const instant = Date.UTC(2026, 6, 1, 9, 0);
    expect(formatDateTime(instant, SERVER_TIME_ZONE, "ja")).toBe(
      "2026/7/1 18:00"
    );
    expect(formatDateTime(instant, "America/New_York", "ja")).toBe(
      "2026/7/1 05:00"
    );
  });
});

describe("localizeDateTime", () => {
  it("`<time datetime>` の ISO 8601 を閲覧者のタイムゾーンで描く", () => {
    expect(
      localizeDateTime(
        new Date(EVENING_JST).toISOString(),
        "America/New_York",
        "ja"
      )
    ).toBe("2026/12/5 04:00");
  });

  it("日付だけの表示も、閲覧者のタイムゾーンの日付になる", () => {
    const datetime = "2026-12-05T20:00:00.000Z";
    expect(localizeDateTime(datetime, "Asia/Tokyo", "ja", true)).toBe(
      "2026/12/6"
    );
    expect(localizeDateTime(datetime, "America/New_York", "en", true)).toBe(
      "Dec 5, 2026"
    );
  });

  it("日本の閲覧者が描き直しても、サーバの文字と同じになる (ちらつかない)", () => {
    // サーバが描いた文字と `datetime` の組を、クライアントが Asia/Tokyo で描き直す。
    // 日付・年の変わり目と、ミリ秒の端数を持つ時刻も混ぜる。
    const instants = [
      EVENING_JST,
      Date.UTC(2026, 11, 4, 15, 30),
      Date.UTC(2026, 11, 31, 15, 0),
      Date.UTC(2026, 11, 31, 14, 59, 59, 999),
      Date.UTC(2026, 0, 1, 0, 0, 0, 1),
      0,
    ];
    for (const instant of instants) {
      const server = formatDateTime(instant, SERVER_TIME_ZONE, "ja");
      const datetime = new Date(instant).toISOString();
      expect(localizeDateTime(datetime, "Asia/Tokyo", "ja")).toBe(server);
    }
  });

  it("読めない値なら null (サーバの文字を残す)", () => {
    expect(localizeDateTime("", "Asia/Tokyo", "ja")).toBeNull();
    expect(localizeDateTime("not a date", "Asia/Tokyo", "ja")).toBeNull();
  });
});
