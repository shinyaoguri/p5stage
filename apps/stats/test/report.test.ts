/**
 * 確定・片付け・保持・公表の決まり (#829 / ADR 0126 決定 7)。
 *
 * 約束は、確定していない月を出さないこと、集計元 (月ごとの DO) を確定より前に片付けること、
 * 少数の区分を残さず、総数との差からも少数の区分を逆算させないこと。
 */

import { describe, expect, it } from "vitest";

import {
  CONFIRM_MARGIN_MS,
  FINALIZE_MARGIN_MS,
  MERGED_BUCKET,
  addMonths,
  exportSql,
  isConfirmed,
  isMonth,
  monthEndMs,
  nextTallyStep,
  parseD1Json,
  retentionCutoff,
  suppressSmallCells,
  toCsv,
  type ReportRow,
} from "../src/report";

function cell(
  bucket: string,
  count: number,
  dimension = "os",
  metric = "view"
): ReportRow {
  return {
    month_jst: "2027-01",
    metric_version: 1,
    metric,
    dimension,
    bucket,
    count,
  };
}

function buckets(rows: readonly ReportRow[]): [string, number][] {
  return rows.map((row) => [row.bucket, row.count]);
}

describe("月の計算", () => {
  it("月をずらす (年をまたぐ)", () => {
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(addMonths("2027-12", 1)).toBe("2028-01");
    expect(addMonths("2029-02", -24)).toBe("2027-02");
  });

  it("月の形を確かめる", () => {
    expect(isMonth("2027-01")).toBe(true);
    for (const bad of ["2027-1", "2027-13", "2027-00", "2027-01-01", "x"]) {
      expect(isMonth(bad)).toBe(false);
    }
  });

  it("月が明けるのは次の月の 1 日 0 時 JST", () => {
    expect(new Date(monthEndMs("2027-01")).toISOString()).toBe(
      "2027-01-31T15:00:00.000Z"
    );
    expect(new Date(monthEndMs("2027-12")).toISOString()).toBe(
      "2027-12-31T15:00:00.000Z"
    );
  });
});

describe("isConfirmed", () => {
  const end = monthEndMs("2027-01");

  it("月が明けて 2 日たつまでは確定しない", () => {
    expect(isConfirmed("2027-01", new Date(end - 1))).toBe(false);
    expect(isConfirmed("2027-01", new Date(end))).toBe(false);
    expect(isConfirmed("2027-01", new Date(end + CONFIRM_MARGIN_MS - 1))).toBe(
      false
    );
    expect(isConfirmed("2027-01", new Date(end + CONFIRM_MARGIN_MS))).toBe(
      true
    );
  });

  it("確定は集計元の片付けより後", () => {
    expect(CONFIRM_MARGIN_MS).toBeGreaterThan(FINALIZE_MARGIN_MS);
  });
});

describe("nextTallyStep", () => {
  const end = monthEndMs("2027-01");

  it("月の途中は、月が明けて 1 日たった時刻に片付けのアラームを張る", () => {
    expect(nextTallyStep("2027-01", new Date("2027-01-10T00:00:00Z"))).toEqual({
      kind: "wait",
      at: end + FINALIZE_MARGIN_MS,
    });
  });

  it("月が明けても余白の間は待つ (届きかけの送信を数え終える)", () => {
    expect(nextTallyStep("2027-01", new Date(end + 1))).toEqual({
      kind: "wait",
      at: end + FINALIZE_MARGIN_MS,
    });
  });

  it("余白を過ぎたら累計を消す", () => {
    expect(
      nextTallyStep("2027-01", new Date(end + FINALIZE_MARGIN_MS))
    ).toEqual({ kind: "delete" });
  });
});

describe("retentionCutoff", () => {
  it("確定から 24 か月を過ぎた月より後を境にする (JST)", () => {
    expect(retentionCutoff(new Date("2029-02-01T00:00:00+09:00"))).toBe(
      "2027-02"
    );
    expect(retentionCutoff(new Date("2029-01-31T23:59:59+09:00"))).toBe(
      "2027-01"
    );
  });
});

describe("suppressSmallCells", () => {
  it("どの区分も閾値以上なら、そのまま件数の多い順に出す", () => {
    const rows = [cell("windows", 12), cell("macos", 30), cell("ios", 10)];
    expect(buckets(suppressSmallCells(rows, 10))).toEqual([
      ["macos", 30],
      ["windows", 12],
      ["ios", 10],
    ]);
  });

  it("閾値に満たない区分を 2 つ以上まとめる", () => {
    const rows = [
      cell("windows", 40),
      cell("linux", 6),
      cell("chromeos", 5),
      cell("macos", 30),
    ];
    expect(buckets(suppressSmallCells(rows, 10))).toEqual([
      ["windows", 40],
      ["macos", 30],
      [MERGED_BUCKET, 11],
    ]);
  });

  it("少数の区分が 1 つだけなら、次に小さい区分も足す (総数との差で分からないように)", () => {
    const rows = [
      cell("windows", 40),
      cell("macos", 30),
      cell("ios", 12),
      cell("linux", 3),
    ];
    expect(buckets(suppressSmallCells(rows, 10))).toEqual([
      ["windows", 40],
      ["macos", 30],
      [MERGED_BUCKET, 15],
    ]);
  });

  it("まとめても閾値に満たなければ、閾値以上になるまで足す", () => {
    const rows = [
      cell("windows", 40),
      cell("ios", 11),
      cell("linux", 2),
      cell("chromeos", 3),
    ];
    expect(buckets(suppressSmallCells(rows, 10))).toEqual([
      ["windows", 40],
      [MERGED_BUCKET, 16],
    ]);
  });

  it("全部をまとめても閾値に満たない軸は出さない", () => {
    const rows = [cell("windows", 4), cell("macos", 3)];
    expect(suppressSmallCells(rows, 10)).toEqual([]);
  });

  it("総数が閾値に満たなければ総数も出さない", () => {
    expect(suppressSmallCells([cell("all", 9, "total")], 10)).toEqual([]);
    expect(buckets(suppressSmallCells([cell("all", 10, "total")], 10))).toEqual(
      [["all", 10]]
    );
  });

  it("軸・計測・版・月ごとに別々に判定する", () => {
    const rows = [
      cell("windows", 4),
      cell("macos", 30),
      cell("JP", 4, "country"),
      cell("US", 30, "country"),
      cell("windows", 4, "os", "code.available"),
      { ...cell("windows", 4), month_jst: "2027-02" },
      { ...cell("windows", 4), metric_version: 2 },
    ];
    // どの軸も「少数 1 つ + 大きい 1 つ」か「少数 1 つだけ」なので、まとめても 1 行になるか出ない。
    const published = suppressSmallCells(rows, 10);
    expect(published).toEqual([
      { ...cell(MERGED_BUCKET, 34, "country") },
      { ...cell(MERGED_BUCKET, 34) },
    ]);
  });

  it("どの出力にも閾値に満たない件数が無い", () => {
    const counts = [1, 2, 3, 5, 8, 9, 10, 11, 13, 21, 34];
    for (let mask = 1; mask < 1 << counts.length; mask += 37) {
      const rows = counts
        .filter((_, i) => mask & (1 << i))
        .map((count, i) => cell(`b${i}`, count));
      for (const row of suppressSmallCells(rows, 10)) {
        expect(row.count).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it("0 件の区分は数えない", () => {
    expect(
      buckets(suppressSmallCells([cell("windows", 0), cell("macos", 12)], 10))
    ).toEqual([["macos", 12]]);
  });
});

describe("toCsv", () => {
  it("見出し行つきの CRLF で書き、カンマや引用符を含む値を囲む", () => {
    expect(toCsv([cell("windows", 12), cell('a,"b"', 10)])).toBe(
      "month_jst,metric_version,metric,dimension,bucket,count\r\n" +
        "2027-01,1,view,os,windows,12\r\n" +
        '2027-01,1,view,os,"a,""b""",10\r\n'
    );
  });
});

describe("exportSql", () => {
  it("月の形を確かめてから文に入れる", () => {
    expect(exportSql("2027-01")).toContain("WHERE month_jst = '2027-01'");
    expect(() => exportSql("2027-01' OR '1'='1")).toThrow();
  });
});

describe("parseD1Json", () => {
  const row = {
    month_jst: "2027-01",
    metric_version: 1,
    metric: "view",
    dimension: "os",
    bucket: "windows",
    count: 12,
  };

  it("wrangler d1 execute --json の結果から行を取り出す", () => {
    const output = JSON.stringify([
      { results: [row], success: true, meta: {} },
    ]);
    expect(parseD1Json(output)).toEqual([row]);
  });

  it("失敗した結果や形の違う行は投げる", () => {
    expect(() =>
      parseD1Json(JSON.stringify([{ results: [row], success: false }]))
    ).toThrow();
    expect(() =>
      parseD1Json(
        JSON.stringify([{ results: [{ ...row, count: "12" }], success: true }])
      )
    ).toThrow();
  });
});
