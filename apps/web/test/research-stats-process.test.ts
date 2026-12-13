/**
 * 研究用の統計の制作過程の計測 (#826 / ADR 0126 決定 5)。
 *
 * コード・過去の版・エディタのそれぞれについて、「その操作ができた表示」(`available`) と
 * 「その表示での最初の明示操作」(`used`) を、1 表示につき最大 1 回ずつ送る。前面でない間は
 * 送らず、`available` は前面になってから送る。`used` は必ず `available` の後に来る。
 */

import { describe, expect, it } from "vitest";

import { ProcessStatsLedger } from "../src/lib/stats/process";

const available = (m: "code" | "revision" | "editor") => ({
  v: 1,
  m,
  e: "available",
});
const used = (m: "code" | "revision" | "editor") => ({ v: 1, m, e: "used" });

describe("ProcessStatsLedger", () => {
  it("操作ができるようになったら available を 1 回だけ送る", () => {
    const ledger = new ProcessStatsLedger(true);
    expect(ledger.available("code")).toEqual([available("code")]);
    expect(ledger.available("code")).toEqual([]);
    expect(ledger.available("revision")).toEqual([available("revision")]);
  });

  it("最初の明示操作で used を 1 回だけ送る", () => {
    const ledger = new ProcessStatsLedger(true);
    ledger.available("code");
    expect(ledger.used("code")).toEqual([used("code")]);
    expect(ledger.used("code")).toEqual([]);
    // 計測ごとに別に数える。
    ledger.available("editor");
    expect(ledger.used("editor")).toEqual([used("editor")]);
  });

  it("available より先に操作が来たら、available を先に送る (used が available を超えない)", () => {
    const ledger = new ProcessStatsLedger(true);
    expect(ledger.used("revision")).toEqual([
      available("revision"),
      used("revision"),
    ]);
    expect(ledger.available("revision")).toEqual([]);
  });

  it("前面でない間は送らず、available は前面になってから 1 回だけ送る", () => {
    const ledger = new ProcessStatsLedger(false);
    expect(ledger.available("code")).toEqual([]);
    expect(ledger.available("editor")).toEqual([]);
    expect(ledger.setForeground(true)).toEqual([
      available("code"),
      available("editor"),
    ]);
    expect(ledger.setForeground(false)).toEqual([]);
    expect(ledger.setForeground(true)).toEqual([]);
  });

  it("前面でない間の操作は数えず、後の前面での操作を最初の明示操作として数える", () => {
    const ledger = new ProcessStatsLedger(true);
    ledger.available("code");
    ledger.setForeground(false);
    expect(ledger.used("code")).toEqual([]);
    ledger.setForeground(true);
    expect(ledger.used("code")).toEqual([used("code")]);
  });

  it("できるようになっていない計測は、前面になっても送らない", () => {
    const ledger = new ProcessStatsLedger(false);
    ledger.available("code");
    expect(ledger.setForeground(true)).toEqual([available("code")]);
    expect(ledger.available("revision")).toEqual([available("revision")]);
  });
});
