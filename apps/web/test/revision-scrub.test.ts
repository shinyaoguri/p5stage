/**
 * 作品ページの版のシークバー (#399 / ADR 0062) の判断。
 *
 * ここが緩むと、右端が最新でないシークバーで「最新へ戻る」が別の版を指したり、
 * 行き来のたびに同じ版を取り直してリクエストが増えたりする。
 */

import { describe, expect, it, vi } from "vitest";

import {
  appendHead,
  prependOlder,
  RevisionCache,
  revisionFromSearch,
  scrubPosition,
  scrubTimeline,
  scrubUrl,
  type ScrubEntry,
} from "../src/lib/sketches/revision-scrub";
import { REVISION_LIST_LIMIT } from "../src/lib/sketches/revision-view";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const D = "d".repeat(40);

/** i 番目の SHA (40 桁)。 */
function sha(i: number): string {
  return i.toString(16).padStart(40, "0");
}

function entry(revision: string, createdAt: number): ScrubEntry {
  return { revision, createdAt };
}

describe("scrubTimeline", () => {
  it("新しい順の履歴を、古い → 新しいに並べ替える", () => {
    const timeline = scrubTimeline([entry(C, 3), entry(B, 2), entry(A, 1)], C);
    expect(timeline?.map((item) => item.revision)).toEqual([A, B, C]);
  });

  it("最新の版が右端に来ないなら出さない", () => {
    // 埋め直しで、今の版より後にコピーした旧版が先頭に並んだ。
    expect(scrubTimeline([entry(A, 3), entry(C, 2), entry(B, 1)], C)).toBe(
      null
    );
  });

  it("最新の版が履歴に無いなら出さない", () => {
    expect(scrubTimeline([entry(B, 2), entry(A, 1)], C)).toBe(null);
    expect(scrubTimeline([entry(B, 2), entry(A, 1)], null)).toBe(null);
  });

  it("版が 1 つしか無ければ動かす先が無い", () => {
    expect(scrubTimeline([entry(C, 1)], C)).toBe(null);
    expect(scrubTimeline([], C)).toBe(null);
  });

  it("同じ版が重なっていても 1 つにまとめる", () => {
    const timeline = scrubTimeline([entry(C, 3), entry(A, 1), entry(A, 1)], C);
    expect(timeline?.map((item) => item.revision)).toEqual([A, C]);
  });
});

describe("appendHead", () => {
  it("進んだ版を右端に足す", () => {
    const next = appendHead([entry(A, 1), entry(B, 2)], entry(C, 3));
    expect(next.map((item) => item.revision)).toEqual([A, B, C]);
  });

  it("既に並んでいる版は足さない", () => {
    const next = appendHead([entry(A, 1), entry(B, 2)], entry(B, 9));
    expect(next).toEqual([entry(A, 1), entry(B, 2)]);
  });

  it("上限を超えたら古い方から落とす", () => {
    const next = appendHead([entry(A, 1), entry(B, 2)], entry(C, 3), 2);
    expect(next.map((item) => item.revision)).toEqual([B, C]);
  });

  it("SSR の件数ちょうどなら、最古を 1 つ落として件数を保つ", () => {
    const timeline = Array.from({ length: REVISION_LIST_LIMIT }, (_, i) =>
      entry(sha(i), i)
    );
    const next = appendHead(timeline, entry(sha(999), 999));
    expect(next.length).toBe(REVISION_LIST_LIMIT);
    expect(next[0]?.revision).toBe(sha(1));
    expect(next.at(-1)?.revision).toBe(sha(999));
  });

  it("左へ伸ばした分は、保存の知らせで押し出さない (#702)", () => {
    const timeline = Array.from({ length: REVISION_LIST_LIMIT + 5 }, (_, i) =>
      entry(sha(i), i)
    );
    const next = appendHead(timeline, entry(sha(999), 999));
    expect(next.length).toBe(REVISION_LIST_LIMIT + 6);
    expect(next[0]?.revision).toBe(sha(0));
  });
});

describe("prependOlder", () => {
  it("取れた古い版 (新しい順) を左に古い順で足し、右端は変えない", () => {
    const next = prependOlder(
      [entry(C, 3), entry(D, 4)],
      [entry(B, 2), entry(A, 1)]
    );
    expect(next.map((item) => item.revision)).toEqual([A, B, C, D]);
  });

  it("既に並んでいる版と、取れた中で重なった版は 1 つにまとめる", () => {
    const next = prependOlder(
      [entry(B, 2), entry(C, 3)],
      [entry(C, 3), entry(A, 1), entry(A, 1)]
    );
    expect(next.map((item) => item.revision)).toEqual([A, B, C]);
  });

  it("何も取れなければ並びはそのまま", () => {
    const timeline = [entry(A, 1), entry(B, 2)];
    expect(prependOlder(timeline, [])).toEqual(timeline);
  });
});

describe("scrubUrl", () => {
  const PAGE = "https://p5stage.test/@alice/AbCdEfGhIjKlMnOp";

  it("過去の版は ?rev= で指す", () => {
    expect(scrubUrl(PAGE, A, C)).toBe(`${PAGE}?rev=${A}`);
    expect(scrubUrl(`${PAGE}?rev=${B}`, A, C)).toBe(`${PAGE}?rev=${A}`);
  });

  it("最新はクエリの無い正規 URL に戻す", () => {
    expect(scrubUrl(`${PAGE}?rev=${A}`, C, C)).toBe(PAGE);
  });

  it("版以外のクエリは残す", () => {
    expect(scrubUrl(`${PAGE}?view=split`, A, C)).toBe(
      `${PAGE}?view=split&rev=${A}`
    );
    expect(scrubUrl(`${PAGE}?view=split&rev=${A}`, C, C)).toBe(
      `${PAGE}?view=split`
    );
  });
});

describe("revisionFromSearch", () => {
  it("?rev= の値を返し、無ければ null", () => {
    expect(revisionFromSearch(`?rev=${A}&view=read`)).toBe(A);
    expect(revisionFromSearch("?view=read")).toBe(null);
    expect(revisionFromSearch("")).toBe(null);
  });
});

describe("scrubPosition", () => {
  it("等間隔に置く", () => {
    expect(scrubPosition(0, 3)).toBe(0);
    expect(scrubPosition(1, 3)).toBe(0.5);
    expect(scrubPosition(2, 3)).toBe(1);
  });

  it("範囲の外は端に寄せる", () => {
    expect(scrubPosition(-1, 3)).toBe(0);
    expect(scrubPosition(5, 3)).toBe(1);
    expect(scrubPosition(0, 1)).toBe(1);
  });
});

describe("RevisionCache", () => {
  it("同じ版は 1 回しか取らない (取っている最中も含む)", async () => {
    const fetcher = vi.fn(async (revision: string) => ({
      "sketch.js": revision,
    }));
    const cache = new RevisionCache(fetcher);

    const first = cache.get(A);
    const second = cache.get(A);
    expect(second).toBe(first);
    await expect(first).resolves.toEqual({ "sketch.js": A });
    await cache.get(A);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("手元にある版は取りに行かない", async () => {
    const fetcher = vi.fn(async () => ({ "sketch.js": "fetched" }));
    const cache = new RevisionCache(fetcher);
    cache.seed(A, { "sketch.js": "seeded" });

    await expect(cache.get(A)).resolves.toEqual({ "sketch.js": "seeded" });
    expect(cache.has(A)).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("失敗は覚えず、次に来たときに取り直す", async () => {
    const fetcher = vi
      .fn<(revision: string) => Promise<Record<string, string>>>()
      .mockRejectedValueOnce(new Error("503"))
      .mockResolvedValueOnce({ "sketch.js": "ok" });
    const cache = new RevisionCache(fetcher);

    await expect(cache.get(A)).rejects.toThrow("503");
    expect(cache.has(A)).toBe(false);
    await expect(cache.get(A)).resolves.toEqual({ "sketch.js": "ok" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
