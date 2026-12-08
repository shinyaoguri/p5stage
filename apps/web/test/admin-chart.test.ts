/**
 * 管理画面のグラフの座標と段階 (#200 / ADR 0034)。
 *
 * 見るのは、値の数や幅が偏った (空・1 点・全部同じ・上限 0) ときにも
 * 座標が NaN にならず、枠からはみ出さないこと。
 */

import { describe, expect, it } from "vitest";

import {
  areaPath,
  barLayout,
  dailyIncrements,
  delta,
  linePath,
  scalePoints,
  usageLevel,
  usageRatio,
} from "../src/lib/admin/chart";
import { formatBytes, formatSigned } from "../src/lib/admin/format";
import { nextDayKey } from "../src/lib/admin/time";

describe("scalePoints", () => {
  it("左が古く右が新しく、最小を下・最大を上に置く", () => {
    const points = scalePoints([1, 3, 2], 100, 20, 2);
    expect(points).toEqual([
      { x: 0, y: 18 },
      { x: 50, y: 2 },
      { x: 100, y: 10 },
    ]);
  });

  it("空なら点を返さない", () => {
    expect(scalePoints([], 100, 20)).toEqual([]);
  });

  it("1 点だけなら右端の真ん中に置く", () => {
    expect(scalePoints([42], 100, 20)).toEqual([{ x: 100, y: 10 }]);
  });

  it("目盛りの日数より少なければ右詰めで置く (引き伸ばさない)", () => {
    const points = scalePoints([1, 2], 100, 20, 2, 5);
    expect(points.map((point) => point.x)).toEqual([75, 100]);
    expect(scalePoints([7], 100, 20, 2, 5)).toEqual([{ x: 100, y: 10 }]);
  });

  it("全部同じ値なら真ん中に横一線 (0 で割らない)", () => {
    const points = scalePoints([5, 5, 5], 100, 20);
    expect(points.map((point) => point.y)).toEqual([10, 10, 10]);
  });

  it("どの点も枠の中に収まる", () => {
    const points = scalePoints([0, 1000, 3, 999_999, 7], 120, 30, 2);
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(120);
      expect(point.y).toBeGreaterThanOrEqual(2);
      expect(point.y).toBeLessThanOrEqual(28);
    }
  });
});

describe("linePath / areaPath", () => {
  const points = [
    { x: 0, y: 10 },
    { x: 50, y: 2 },
  ];

  it("折れ線は M で始まり L でつなぐ", () => {
    expect(linePath(points)).toBe("M0 10 L50 2");
    expect(linePath([])).toBe("");
  });

  it("塗りの領域は底まで下ろして閉じる。2 点未満では描かない", () => {
    expect(areaPath(points, 20)).toBe("M0 10 L50 2 L50 20 L0 20 Z");
    expect(areaPath([{ x: 0, y: 1 }], 20)).toBe("");
  });
});

describe("delta", () => {
  it("増えた・減った・変わらないを分ける", () => {
    expect(delta(10, 7)).toEqual({ diff: 3, direction: "up" });
    expect(delta(5, 7)).toEqual({ diff: -2, direction: "down" });
    expect(delta(7, 7)).toEqual({ diff: 0, direction: "flat" });
  });

  it("比べる記録が無ければ出さない", () => {
    expect(delta(10, undefined)).toBeNull();
  });
});

describe("容量の段階", () => {
  it("80% から注意、上限を超えたら超過", () => {
    expect(usageLevel(79, 100)).toBe("ok");
    expect(usageLevel(80, 100)).toBe("warn");
    expect(usageLevel(100, 100)).toBe("warn");
    expect(usageLevel(101, 100)).toBe("over");
  });

  it("上限 0 の人は、何か持っていれば超過", () => {
    expect(usageLevel(0, 0)).toBe("ok");
    expect(usageLevel(1, 0)).toBe("over");
  });

  it("棒の長さは 0–1 に収める", () => {
    expect(usageRatio(50, 100)).toBe(0.5);
    expect(usageRatio(300, 100)).toBe(1);
    expect(usageRatio(0, 0)).toBe(0);
    expect(usageRatio(1, 0)).toBe(1);
  });
});

describe("formatSigned", () => {
  it("符号を付け、0 は ± にする", () => {
    expect(formatSigned(3)).toBe("+3");
    expect(formatSigned(-2)).toBe("−2");
    expect(formatSigned(0)).toBe("±0");
    expect(formatSigned(1200)).toBe("+1,200");
  });

  it("値の書式を差し替えられる", () => {
    expect(formatSigned(-1024, formatBytes)).toBe("−1.0 KB");
  });
});

describe("barLayout", () => {
  it("0 を底にして、最大の棒が枠いっぱいになる", () => {
    const { bars, baseline, slot } = barLayout([1, 2], 20, 10, 0);
    expect(baseline).toBe(10);
    expect(slot).toBe(10);
    expect(bars).toEqual([
      { x: 0, y: 5, width: 10, height: 5 },
      { x: 10, y: 0, width: 10, height: 10 },
    ]);
  });

  it("負の値は 0 の線から下へ伸ばす", () => {
    const { bars, baseline } = barLayout([3, -1], 20, 8, 0);
    expect(baseline).toBe(6);
    expect(bars[1]).toEqual({ x: 10, y: 6, width: 10, height: 2 });
  });

  it("値の無い日は棒を描かず、全部 0 なら高さ 0", () => {
    const { bars } = barLayout([0, null, 0], 30, 10);
    expect(bars[1]).toBeNull();
    expect(bars[0]?.height).toBe(0);
    expect(bars[2]?.height).toBe(0);
  });

  it("空なら棒は無い", () => {
    expect(barLayout([], 30, 10).bars).toEqual([]);
  });
});

describe("dailyIncrements", () => {
  const rows = [
    { day: "2026-11-28", n: 10 },
    { day: "2026-11-29", n: 13 },
    { day: "2026-12-01", n: 20 },
    { day: "2026-12-02", n: 19 },
  ];

  it("前日の行との差を取り、日が飛んだら値を出さない", () => {
    expect(dailyIncrements(rows, (row) => row.n, nextDayKey)).toEqual([
      { day: "2026-11-29", value: 3 },
      { day: "2026-12-01", value: null },
      { day: "2026-12-02", value: -1 },
    ]);
  });

  it("月末・年末をまたいでも翌日を数える", () => {
    expect(nextDayKey("2026-11-30")).toBe("2026-12-01");
    expect(nextDayKey("2026-12-31")).toBe("2027-01-01");
    expect(nextDayKey("2028-02-28")).toBe("2028-02-29");
  });

  it("行が 1 つ以下なら増分は無い", () => {
    expect(
      dailyIncrements(rows.slice(0, 1), (row) => row.n, nextDayKey)
    ).toEqual([]);
  });
});
