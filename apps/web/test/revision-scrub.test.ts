/**
 * 作品ページの版のシークバー (#399 / ADR 0062) の判断。
 *
 * ここが緩むと、右端が最新でないシークバーで「最新へ戻る」が別の版を指したり、
 * 行き来のたびに同じ版を取り直してリクエストが増えたり、長いライブを追う間に届いた版を
 * すべてメモリに抱え続けたりする (#912)。
 */

import { describe, expect, it, vi } from "vitest";

import {
  appendHead,
  neighborMilestone,
  prependOlder,
  REVISION_CACHE_MAX_ENTRIES,
  revisionBytes,
  RevisionCache,
  revisionFromSearch,
  scrubPosition,
  scrubTicks,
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
    const next = appendHead([entry(A, 1), entry(B, 2)], entry(C, 3), null, 2);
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

describe("appendHead (見ている版 — #915)", () => {
  const full = Array.from({ length: REVISION_LIST_LIMIT }, (_, i) =>
    entry(sha(i), i)
  );

  it("左端の版を見ている間は、保存の知らせで落とさない", () => {
    const next = appendHead(full, entry(sha(999), 999), sha(0));
    expect(next[0]?.revision).toBe(sha(0));
    expect(next.length).toBe(REVISION_LIST_LIMIT + 1);
  });

  it("見ている版より古い分だけを落とす", () => {
    const next = appendHead(full, entry(sha(999), 999), sha(5));
    expect(next[0]?.revision).toBe(sha(1));
    expect(next.length).toBe(REVISION_LIST_LIMIT);
  });
});

describe("neighborMilestone (#915)", () => {
  const end = (revision: string, at: number): ScrubEntry => ({
    ...entry(revision, at),
    sessionEnd: true,
  });
  const none = new Set<string>();

  it("編集の回の終わりと最新へ、1 つずつ飛ぶ", () => {
    const timeline = [entry(A, 1), end(B, 2), entry(C, 3), entry(D, 4)];
    expect(neighborMilestone(timeline, none, 3, -1)).toBe(1);
    expect(neighborMilestone(timeline, none, 2, -1)).toBe(1);
    expect(neighborMilestone(timeline, none, 0, 1)).toBe(1);
    // 右端は印が無くても節目 (最新)。
    expect(neighborMilestone(timeline, none, 1, 1)).toBe(3);
  });

  it("提出した版にも止まる", () => {
    const timeline = [entry(A, 1), entry(B, 2), entry(C, 3), entry(D, 4)];
    expect(neighborMilestone(timeline, new Set([C]), 3, -1)).toBe(2);
    expect(neighborMilestone(timeline, new Set([C]), 0, 1)).toBe(2);
  });

  it("並んでいる中に無ければ null。今いる節目には止まらない", () => {
    const timeline = [entry(A, 1), end(B, 2), entry(C, 3)];
    expect(neighborMilestone(timeline, none, 1, -1)).toBe(null);
    expect(neighborMilestone(timeline, none, 2, 1)).toBe(null);
    // 並んでいない版の提出は、数えない。
    expect(neighborMilestone(timeline, new Set([D]), 1, -1)).toBe(null);
  });

  it("720 版あっても 1 回で前の節目に着く", () => {
    const timeline = Array.from({ length: 720 }, (_, i) =>
      i === 12 ? end(sha(i), i) : entry(sha(i), i)
    );
    expect(neighborMilestone(timeline, none, 719, -1)).toBe(12);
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

/** 外から resolve / reject できる取得 (取っている最中を作る)。 */
function deferredFetcher() {
  const waiting = new Map<
    string,
    {
      resolve: (files: Record<string, string>) => void;
      reject: (error: Error) => void;
    }
  >();
  const fetcher = vi.fn(
    (revision: string) =>
      new Promise<Record<string, string>>((resolve, reject) => {
        waiting.set(revision, { resolve, reject });
      })
  );
  return {
    fetcher,
    resolve(revision: string, files: Record<string, string> = {}) {
      waiting.get(revision)?.resolve({ "sketch.js": revision, ...files });
    },
    reject(revision: string) {
      waiting.get(revision)?.reject(new Error("404"));
    },
  };
}

/** 版の SHA を中身にして返す取得。 */
function echoFetcher() {
  return vi.fn(async (revision: string) => ({ "sketch.js": revision }));
}

/**
 * 作品ページの閲覧者の真似 (`SketchView`)。取れた版を画面に出し、実行もする。
 * 画面に出ている版と実行中の版をキャッシュに守らせる。
 */
class FakeViewer {
  viewing: string | null = null;
  running: string | null = null;
  readonly fetcher = echoFetcher();
  readonly cache: RevisionCache;
  readonly #fetched = new Set<string>();
  refetches = 0;

  constructor(options: { maxEntries?: number } = {}) {
    this.cache = new RevisionCache(
      (revision) => {
        if (this.#fetched.has(revision)) this.refetches += 1;
        this.#fetched.add(revision);
        return this.fetcher(revision);
      },
      { ...options, pinned: () => [this.viewing, this.running] }
    );
  }

  /** 開いた時点の版 (DOM にある)。 */
  open(revision: string): void {
    this.#fetched.add(revision);
    this.cache.seed(revision, { "sketch.js": revision });
    this.viewing = revision;
    this.running = revision;
  }

  async show(revision: string): Promise<void> {
    await this.cache.get(revision);
    this.viewing = revision;
    this.running = revision;
  }
}

describe("RevisionCache の上限 (#912)", () => {
  it("件数の上限を超えたら、最近使っていない版から手放す", async () => {
    const fetcher = echoFetcher();
    const cache = new RevisionCache(fetcher, { maxEntries: 3 });

    await cache.get(A);
    await cache.get(B);
    await cache.get(C);
    // A を使い直したので、いちばん使っていないのは B。
    await cache.get(A);
    await cache.get(D);

    expect(cache.size).toBe(3);
    expect(cache.has(B)).toBe(false);
    expect([A, C, D].every((revision) => cache.has(revision))).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("容量の上限を超えたら、件数に余裕があっても古い方から手放す", async () => {
    const cache = new RevisionCache(
      async () => ({ "a.js": "x".repeat(99) }),
      // 1 版 = (4 + 99) × 2 = 206 バイト。2 版までしか収まらない。
      { maxEntries: 10, maxBytes: 500 }
    );

    await cache.get(A);
    await cache.get(B);
    expect(cache.bytes).toBe(412);
    await cache.get(C);

    expect(cache.has(A)).toBe(false);
    expect(cache.size).toBe(2);
    expect(cache.bytes).toBe(412);
  });

  it("画面に出ている版と実行中の版は、いちばん古くても手放さない", async () => {
    const pinned = [A, B];
    const cache = new RevisionCache(echoFetcher(), {
      maxEntries: 2,
      pinned: () => pinned,
    });
    cache.seed(A, { "sketch.js": "seeded" });
    await cache.get(B);
    await cache.get(C);
    await cache.get(D);

    expect(cache.has(A)).toBe(true);
    expect(cache.has(B)).toBe(true);
    // C は守られていないので、D が来た時点で手放す。D はいま取れた版なので持つ。
    expect(cache.has(C)).toBe(false);
    expect(cache.has(D)).toBe(true);
  });

  it("取っている最中の版は、他の版で溢れても手放さず、取れたら覚える (二重に取らない)", async () => {
    const pending = deferredFetcher();
    const cache = new RevisionCache(pending.fetcher, { maxEntries: 2 });

    const slow = cache.get(A);
    for (const revision of [B, C, D]) {
      const done = cache.get(revision);
      pending.resolve(revision);
      await done;
    }
    // 取っている最中にもう一度来ても、同じ取得を待つ。
    expect(cache.get(A)).toBe(slow);
    pending.resolve(A);
    await expect(slow).resolves.toEqual({ "sketch.js": A });

    await cache.get(A);
    expect(cache.has(A)).toBe(true);
    expect(pending.fetcher).toHaveBeenCalledTimes(4);
  });

  it("取っている最中に新しい版が届いても、両方を 1 回ずつ取って覚える", async () => {
    const pending = deferredFetcher();
    const cache = new RevisionCache(pending.fetcher);

    // 閲覧者が過去の版 A で止まった直後に、作者の保存で最新 B が届いた。
    const scrub = cache.get(A);
    const head = cache.get(B);
    pending.resolve(B);
    await head;
    pending.resolve(A);
    await scrub;

    expect(cache.has(A)).toBe(true);
    expect(cache.has(B)).toBe(true);
    expect(pending.fetcher).toHaveBeenCalledTimes(2);
  });

  it("1 版で容量の上限を超える版は、守られている間だけ持ち、外れたら次の整理で手放す", async () => {
    let pinned: string[] = [];
    const cache = new RevisionCache(
      async (revision) =>
        revision === A ? { "a.js": "x".repeat(1000) } : { "a.js": "x" },
      { maxEntries: 10, maxBytes: 100, pinned: () => pinned }
    );
    await cache.get(B);

    // 取れた直後は (これから画面に出すので) 持つ。上限に収めるため他の版を手放す。
    await cache.get(A);
    expect(cache.has(A)).toBe(true);
    expect(cache.has(B)).toBe(false);

    // 画面に出ている間は、他の版が来ても手放さない。
    pinned = [A];
    await cache.get(C);
    expect(cache.has(A)).toBe(true);

    // 別の版へ移った後の整理で手放す。
    pinned = [C];
    await cache.get(D);
    expect(cache.has(A)).toBe(false);
    expect(cache.bytes).toBeLessThanOrEqual(100);
  });

  it("手放した版は取り直す。取り直せなければ wasEvicted で分かり、失敗は覚えない", async () => {
    const pending = deferredFetcher();
    const cache = new RevisionCache(pending.fetcher, { maxEntries: 1 });
    cache.seed(A, { "sketch.js": "seeded" });
    const next = cache.get(B);
    pending.resolve(B);
    await next;
    expect(cache.wasEvicted(A)).toBe(true);

    // ライブが終わって、編集中の版が伏せられた (404)。
    const refetch = cache.get(A);
    pending.reject(A);
    await expect(refetch).rejects.toThrow("404");
    expect(cache.has(A)).toBe(false);
    expect(cache.wasEvicted(A)).toBe(true);

    // 次に来たときにもう一度取る。取れたら手放した印は消える。
    const retry = cache.get(A);
    pending.resolve(A);
    await retry;
    expect(cache.wasEvicted(A)).toBe(false);
    expect(pending.fetcher).toHaveBeenCalledTimes(3);
  });

  it("一度も持っていない版が取れなくても、手放した版とは言わない", async () => {
    const cache = new RevisionCache(async () => {
      throw new Error("404");
    });
    await expect(cache.get(A)).rejects.toThrow("404");
    expect(cache.wasEvicted(A)).toBe(false);
  });

  it("720 版を追ってから直近 20 版を往復しても、持つのは上限まで・取り直しは 0 (#908 の試験)", async () => {
    const viewer = new FakeViewer();
    viewer.open(sha(0));
    for (let i = 1; i <= 720; i++) await viewer.show(sha(i));

    const recent = Array.from({ length: REVISION_LIST_LIMIT }, (_, k) =>
      sha(720 - k)
    );
    for (let sweep = 0; sweep < 38; sweep++) {
      for (const revision of sweep % 2 === 0 ? recent : [...recent].reverse()) {
        await viewer.show(revision);
      }
    }

    expect(viewer.cache.size).toBe(REVISION_CACHE_MAX_ENTRIES);
    expect(viewer.fetcher).toHaveBeenCalledTimes(720);
    expect(viewer.refetches).toBe(0);
  });

  it("目盛りの外の版と直近 20 版を見比べても、取り直すのは最初の 1 回だけ (20 件では毎回取り直す)", async () => {
    const viewer = new FakeViewer();
    viewer.open(sha(0));
    for (let i = 1; i <= 720; i++) await viewer.show(sha(i));

    // 開いた時点の版 (720 版を追う間に手放した) と、直近 20 版を交互に見る。
    for (let round = 0; round < 10; round++) {
      await viewer.show(sha(0));
      for (let k = 0; k < REVISION_LIST_LIMIT; k++) {
        await viewer.show(sha(720 - k));
      }
    }

    expect(viewer.refetches).toBe(1);
  });
});

describe("revisionBytes", () => {
  it("ファイル名と中身の長さを UTF-16 の 2 バイトで数える", () => {
    expect(revisionBytes({ "sketch.js": "abc", "a.js": "あ" })).toBe(
      (9 + 3 + 4 + 1) * 2
    );
    expect(revisionBytes({})).toBe(0);
  });
});

describe("scrubTicks (#914)", () => {
  it("60 件までは版ごとに 1 本", () => {
    expect(scrubTicks(5).map((tick) => tick.position)).toEqual([
      0, 0.25, 0.5, 0.75, 1,
    ]);
    expect(scrubTicks(60)).toHaveLength(60);
  });

  it("長い並びでは間引き、両端は残す", () => {
    const ticks = scrubTicks(720);
    expect(ticks).toHaveLength(60);
    expect(ticks[0]?.position).toBe(0);
    expect(ticks.at(-1)?.position).toBe(1);
  });

  it("編集の回の境目は、同じ位置の目盛りに代えて 1 本だけ描く (#1511)", () => {
    expect(scrubTicks(5, [2])).toEqual([
      { position: 0, sessionEnd: false },
      { position: 0.25, sessionEnd: false },
      { position: 0.5, sessionEnd: true },
      { position: 0.75, sessionEnd: false },
      { position: 1, sessionEnd: false },
    ]);
  });

  it("長い並びでも、境目は間引かずにその版の位置へ描く (#1511)", () => {
    const ends = scrubTicks(720, [100, 401]).filter((tick) => tick.sessionEnd);
    expect(ends.map((tick) => tick.position)).toEqual([100 / 719, 401 / 719]);
  });
});
