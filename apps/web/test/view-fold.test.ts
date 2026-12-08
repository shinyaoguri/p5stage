/**
 * 閲覧数を日次で集計するときの匙加減 (#201 / ADR 0033 の決定 4)。
 *
 * 集計は Cron からしか走らず、相手 (Analytics Engine の SQL API) は本番のアカウントに
 * しか無い。「どの日を集計するか」「何を聞くか」「返ってきたものをどう読むか」を
 * ここで固定する。
 *
 * 間違うと**数が抜ける** (集計しない日ができる) か**数が膨らむ** (同じ閲覧を別の日にも
 * 数える) 方向に効くので、日付の変わり目と、集計済みの日の記録の進め方を厚く見る。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  buildViewQuery,
  CLOUDFLARE_API_ORIGIN,
  dayRange,
  estimateViews,
  isAccountId,
  isDayKey,
  MAX_FOLD_DAYS,
  parseViewRows,
  planViewFold,
  QUERY_PAGE_SIZE,
  REFOLD_DAYS,
  resolveSqlApiOrigin,
  RETENTION_DAYS,
  sqlApiUrl,
  toDailyViews,
  VIEW_DATASET,
} from "../src/lib/sketches/view-fold-plan";
import { viewDayKey } from "../src/lib/sketches/views";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Cron が起きる時刻 (04:17 UTC = 13:17 JST) の、JST 2026-12-04。 */
const NOW = Date.parse("2026-12-04T04:17:00Z");

const A = "AAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBB";

describe("planViewFold", () => {
  it("毎日走っていれば、昨日と、集計し直す 1 日前を集計する", () => {
    // 前回 (12-03 の起動) は 12-02 まで集計している。
    expect(planViewFold("2026-12-02", NOW)).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
    expect(REFOLD_DAYS).toBe(2);
  });

  it("今日の分は集計しない (終わった日だけ)", () => {
    const days = planViewFold("2026-12-02", NOW);
    expect(days).not.toContain(viewDayKey(NOW));
    expect(days.at(-1)).toBe("2026-12-03");
  });

  it("同じ日にもう一度走っても、進む先は無く、直近を集計し直すだけ", () => {
    expect(planViewFold("2026-12-03", NOW)).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  it("日付の変わり目 (JST 0 時 = UTC 15 時) で「昨日」が切り替わる", () => {
    const before = Date.parse("2026-12-04T14:59:59.999Z");
    const after = Date.parse("2026-12-04T15:00:00.000Z");
    expect(planViewFold("2026-12-03", before).at(-1)).toBe("2026-12-03");
    expect(planViewFold("2026-12-03", after).at(-1)).toBe("2026-12-04");
  });

  it("記録が無ければ、1 回で集計できる分だけさかのぼる", () => {
    const days = planViewFold(null, NOW);
    expect(days).toHaveLength(MAX_FOLD_DAYS);
    expect(days[0]).toBe("2026-11-27");
    expect(days.at(-1)).toBe("2026-12-03");
  });

  it("何日か止まっていたら、記録の翌日から古い順に上限まで進める", () => {
    // 12 日分の遅れ。1 回では追い付かない。
    const days = planViewFold("2026-11-21", NOW);
    expect(days).toHaveLength(MAX_FOLD_DAYS);
    expect(days[0]).toBe("2026-11-22");
    expect(days.at(-1)).toBe("2026-11-28");

    // 次の起動 (翌日) は続きから。飛ばした日が無い。
    const next = planViewFold("2026-11-28", NOW + DAY_MS);
    expect(next[0]).toBe("2026-11-29");
  });

  it("日付は 1 日ずつ連続し、重なりも抜けも無い", () => {
    const days = planViewFold(null, NOW);
    for (let index = 1; index < days.length; index += 1) {
      const previous = dayRange(days[index - 1] ?? "");
      const current = dayRange(days[index] ?? "");
      expect(current?.from).toBe(previous?.to);
    }
  });

  it("AE がデータを持っている期間より前へはさかのぼらない", () => {
    const days = planViewFold("2020-01-01", NOW);
    expect(days[0]).toBe(viewDayKey(NOW - RETENTION_DAYS * DAY_MS));
    expect(days).toHaveLength(MAX_FOLD_DAYS);
  });

  it("読めない記録・未来の記録でも、直近は集計する", () => {
    expect(planViewFold("こわれた値", NOW).at(-1)).toBe("2026-12-03");
    expect(planViewFold("2026-02-31", NOW).at(-1)).toBe("2026-12-03");
    expect(planViewFold("2099-01-01", NOW)).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  it("月と年をまたいで数えられる", () => {
    const newYear = Date.parse("2027-01-01T04:17:00Z");
    expect(planViewFold("2026-12-30", newYear)).toEqual([
      "2026-12-30",
      "2026-12-31",
    ]);
  });
});

describe("isDayKey", () => {
  it("実在する日付だけを通す", () => {
    expect(isDayKey("2026-12-04")).toBe(true);
    expect(isDayKey("2028-02-29")).toBe(true);
    expect(isDayKey("2026-02-29")).toBe(false);
    expect(isDayKey("2026-13-01")).toBe(false);
    expect(isDayKey("2026-12-4")).toBe(false);
    expect(isDayKey("")).toBe(false);
  });
});

describe("dayRange", () => {
  it("JST の 0 時から翌日の 0 時まで (UNIX 秒)", () => {
    const range = dayRange("2026-12-03");
    expect(range).toEqual({
      from: Date.parse("2026-12-02T15:00:00Z") / 1000,
      to: Date.parse("2026-12-03T15:00:00Z") / 1000,
    });
  });

  it("その日の最初と最後の瞬間が、同じ日として数えられる", () => {
    const range = dayRange("2026-12-03");
    if (range === null) throw new Error("範囲を作れません");
    // 閲覧を書くときの日付 (`viewDayKey`) と、集計の範囲が同じ境界で切れている。
    expect(viewDayKey(range.from * 1000)).toBe("2026-12-03");
    expect(viewDayKey(range.to * 1000 - 1)).toBe("2026-12-03");
    expect(viewDayKey(range.from * 1000 - 1)).toBe("2026-12-02");
    expect(viewDayKey(range.to * 1000)).toBe("2026-12-04");
  });

  it("読めない日付は null", () => {
    expect(dayRange("2026-02-31")).toBeNull();
    expect(dayRange("yesterday")).toBeNull();
  });
});

describe("buildViewQuery", () => {
  const range = { from: 1_800_000_000, to: 1_800_086_400 };

  it("間引きを戻して数える (COUNT ではなく SUM(_sample_interval))", () => {
    const sql = buildViewQuery(range, 0, QUERY_PAGE_SIZE);
    expect(sql).toContain("SUM(_sample_interval) AS events");
    expect(sql).toContain("COUNT(DISTINCT blob1) AS visitors");
    expect(sql).toContain("GROUP BY index1");
    expect(sql).toContain(`FROM ${VIEW_DATASET}`);
  });

  it("範囲は UNIX 秒で、from 以上 to 未満", () => {
    const sql = buildViewQuery(range, 0, QUERY_PAGE_SIZE);
    expect(sql).toContain("timestamp >= toDateTime(1800000000)");
    expect(sql).toContain("timestamp < toDateTime(1800086400)");
  });

  it("1 ページ目は OFFSET を付けず、続きだけ付ける", () => {
    expect(buildViewQuery(range, 0, 100)).toContain(" LIMIT 100\n");
    expect(buildViewQuery(range, 0, 100)).not.toContain("OFFSET");
    expect(buildViewQuery(range, 200, 100)).toContain(" LIMIT 100 OFFSET 200");
  });

  it("整数でない値は SQL に埋めない", () => {
    expect(() => buildViewQuery({ from: 1.5, to: 2 }, 0, 10)).toThrow(
      RangeError
    );
    expect(() => buildViewQuery(range, -1, 10)).toThrow(RangeError);
    expect(() => buildViewQuery(range, 0, Number.NaN)).toThrow(RangeError);
  });

  it("データセット名が wrangler.jsonc のバインディングと揃っている", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    expect(config).toContain(`"dataset": "${VIEW_DATASET}"`);
    expect(config).toContain('"binding": "SKETCH_VIEWS"');
  });
});

describe("resolveSqlApiOrigin / sqlApiUrl", () => {
  it("差し替えが無ければ本物の Cloudflare", () => {
    expect(resolveSqlApiOrigin(undefined)).toBe(CLOUDFLARE_API_ORIGIN);
    expect(resolveSqlApiOrigin("")).toBe(CLOUDFLARE_API_ORIGIN);
  });

  it("ループバックへの差し替えだけを受ける (トークンを外へ流さない)", () => {
    expect(resolveSqlApiOrigin("http://localhost:8792")).toBe(
      "http://localhost:8792"
    );
    expect(resolveSqlApiOrigin("http://127.0.0.1:9000/path?x=1")).toBe(
      "http://127.0.0.1:9000"
    );
    expect(resolveSqlApiOrigin("https://evil.example")).toBe(
      CLOUDFLARE_API_ORIGIN
    );
    expect(resolveSqlApiOrigin("http://localhost.evil.example")).toBe(
      CLOUDFLARE_API_ORIGIN
    );
    expect(resolveSqlApiOrigin("javascript:alert(1)")).toBe(
      CLOUDFLARE_API_ORIGIN
    );
  });

  it("アカウント ID は 16 進 32 桁だけを通す (パスに入れるため)", () => {
    expect(isAccountId("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isAccountId("0123456789ABCDEF0123456789ABCDEF")).toBe(true);
    expect(isAccountId("")).toBe(false);
    expect(isAccountId("../../zones")).toBe(false);
    expect(isAccountId("0123456789abcdef0123456789abcde")).toBe(false);
  });

  it("SQL API の URL を組み立てる", () => {
    expect(
      sqlApiUrl(CLOUDFLARE_API_ORIGIN, "0123456789abcdef0123456789abcdef")
    ).toBe(
      "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/analytics_engine/sql"
    );
  });
});

describe("parseViewRows", () => {
  it("数値でも、数字の文字列でも読む (64 bit の整数は文字列で返ることがある)", () => {
    const parsed = parseViewRows({
      meta: [],
      data: [
        { sketch_id: A, events: 3, points: 3, visitors: 2 },
        { sketch_id: B, events: "40", points: "4", visitors: "4" },
      ],
      rows: 2,
    });
    expect(parsed).toEqual({
      rows: [
        { sketchId: A, events: 3, points: 3, visitors: 2 },
        { sketchId: B, events: 40, points: 4, visitors: 4 },
      ],
      received: 2,
    });
  });

  it("閲覧の無い日は空 (失敗ではない)", () => {
    expect(parseViewRows({ meta: [], data: [], rows: 0 })).toEqual({
      rows: [],
      received: 0,
    });
  });

  it("形の違う応答は丸ごと捨てる", () => {
    expect(parseViewRows(null)).toBeNull();
    expect(parseViewRows("upstream error")).toBeNull();
    expect(parseViewRows({})).toBeNull();
    expect(parseViewRows({ data: "none" })).toBeNull();
    expect(parseViewRows({ errors: [{ message: "bad token" }] })).toBeNull();
  });

  it("読めない行が 1 つでもあれば丸ごと捨てる (欠けた数で集計しない)", () => {
    const good = { sketch_id: A, events: 1, points: 1, visitors: 1 };
    expect(
      parseViewRows({ data: [good, { sketch_id: B, events: "many" }] })
    ).toBeNull();
    expect(
      parseViewRows({
        data: [good, { sketch_id: B, events: -1, points: 1, visitors: 1 }],
      })
    ).toBeNull();
    expect(
      parseViewRows({
        data: [good, { sketch_id: 7, events: 1, points: 1, visitors: 1 }],
      })
    ).toBeNull();
    expect(parseViewRows({ data: [good, null] })).toBeNull();
  });

  it("作品 ID の形をしていない index は読み飛ばすが、受け取った行数には数える", () => {
    const parsed = parseViewRows({
      data: [
        { sketch_id: "not-a-sketch", events: 5, points: 5, visitors: 5 },
        { sketch_id: A, events: 1, points: 1, visitors: 1 },
      ],
    });
    expect(parsed?.rows.map((row) => row.sketchId)).toEqual([A]);
    // ページの続きがあるかは受け取った行数で決める。読み飛ばしで早合点しない。
    expect(parsed?.received).toBe(2);
  });
});

describe("estimateViews", () => {
  const row = (events: number, points: number, visitors: number) => ({
    sketchId: A,
    events,
    points,
    visitors,
  });

  it("間引かれていなければ、重複をまとめた人数がそのまま閲覧数", () => {
    expect(estimateViews(row(5, 5, 5))).toBe(5);
    // 同じ人が 3 回 (再読み込み・別タブ)。
    expect(estimateViews(row(3, 3, 1))).toBe(1);
    expect(estimateViews(row(10, 10, 4))).toBe(4);
  });

  it("間引かれていたら、残った 1 行が代表する点の数を掛けて戻す", () => {
    // 1/10 に間引かれて 100 行が残り、そのうち 90 種類。
    expect(estimateViews(row(1000, 100, 90))).toBe(900);
    // 行ごとに間引きの率が違っても、平均で戻す。
    expect(estimateViews(row(250, 100, 100))).toBe(250);
  });

  it("点が無ければ 0", () => {
    expect(estimateViews(row(0, 0, 0))).toBe(0);
  });

  it("点があるのに種類数が 0 (ハッシュが空) でも、1 人は見ている", () => {
    expect(estimateViews(row(4, 4, 0))).toBe(1);
  });

  it("種類数が行の数を超えていたら、行の数までに抑える", () => {
    expect(estimateViews(row(3, 3, 99))).toBe(3);
  });
});

describe("toDailyViews", () => {
  it("作品ごとの閲覧数に直し、0 の行は落とす", () => {
    expect(
      toDailyViews([
        { sketchId: A, events: 3, points: 3, visitors: 2 },
        { sketchId: B, events: 0, points: 0, visitors: 0 },
      ])
    ).toEqual([{ id: A, views: 2 }]);
  });

  it("同じ作品が 2 度現れても足さない (ページの継ぎ目で二重に数えない)", () => {
    expect(
      toDailyViews([
        { sketchId: A, events: 3, points: 3, visitors: 3 },
        { sketchId: A, events: 3, points: 3, visitors: 3 },
      ])
    ).toEqual([{ id: A, views: 3 }]);
  });

  it("空なら空", () => {
    expect(toDailyViews([])).toEqual([]);
  });
});
