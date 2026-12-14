/**
 * 削除した作品の消し残しの回収 (`deleted-sketches` — #165 / ADR 0026) が残す結果 (#710)。
 *
 * 運営は日次 Cron のログの 1 行で滞留を見分ける (`docs/operations.md` の「日次 Cron」)。
 * 数が実際と食い違うと、溜まっているのに「片付いている」と読み違えるので、消せた数・
 * 失敗の数・上限まで引いたかを確かめる。
 */

import { describe, expect, it, vi } from "vitest";

import { purgePendingDeletions } from "../src/lib/sketches/purge";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const LIMIT = 3;

function sketches(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `sketch-${i}`,
    gistId: i % 2 === 0 ? `gist-${i}` : null,
  }));
}

describe("purgePendingDeletions", () => {
  it("引いた分を全部消せたら、失敗 0 で上限には届いていないと残す", async () => {
    const purge = vi.fn(() => Promise.resolve());
    const report = await purgePendingDeletions(sketches(2), purge, LIMIT);
    expect(report).toEqual({
      pending: 2,
      purged: 2,
      failed: 0,
      limited: false,
    });
    expect(purge).toHaveBeenNthCalledWith(1, "sketch-0", "gist-0");
    expect(purge).toHaveBeenNthCalledWith(2, "sketch-1", null);
  });

  it("1 件の失敗で残りを止めず、失敗の数を分けて残す", async () => {
    const purge = vi.fn((id: string) =>
      id === "sketch-1"
        ? Promise.reject(new Error("R2 が落ちている"))
        : Promise.resolve()
    );
    const report = await purgePendingDeletions(sketches(3), purge, LIMIT);
    expect(purge).toHaveBeenCalledTimes(3);
    expect(report).toMatchObject({ pending: 3, purged: 2, failed: 1 });
  });

  it("上限まで引いた起動は limited と残す (境界: 上限ちょうど)", async () => {
    const purge = vi.fn(() => Promise.resolve());
    expect(
      (await purgePendingDeletions(sketches(LIMIT), purge, LIMIT)).limited
    ).toBe(true);
    expect(
      (await purgePendingDeletions(sketches(LIMIT - 1), purge, LIMIT)).limited
    ).toBe(false);
  });

  it("消し残しが無い日も 0 件の結果を返す", async () => {
    const purge = vi.fn(() => Promise.resolve());
    const report = await purgePendingDeletions([], purge, LIMIT);
    expect(report).toEqual({
      pending: 0,
      purged: 0,
      failed: 0,
      limited: false,
    });
    expect(purge).not.toHaveBeenCalled();
  });
});
