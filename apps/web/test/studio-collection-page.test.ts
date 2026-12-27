/**
 * コレクションのページとフォルダの一覧の組み立て (#762 / #917)。
 *
 * - ページの格子: 作業中と出された作品を 1 つの格子に混ぜる (案 B)。出された作品と同じ
 *   作品は 1 枚にまとめて作業中の印を足し、出されていない作業中の作品 (雛形から派生した
 *   もの) は先頭に置く
 * - フォルダの 1 行: 縮小画は最大 4 枚、残りは件数で言う。作業中は人数で数える
 */

import { describe, expect, it } from "vitest";

import {
  FOLDER_THUMBNAIL_LIMIT,
  collectionTiles,
  createdCollectionId,
  folderThumbnails,
  receivingChip,
  workingAuthorCount,
  workingInCollection,
} from "../src/lib/studios/collection-page";
import { tileShown } from "../src/scripts/studios/tile-filter";

const entry = (id: string) => ({ sketch: { id } });
const working = (id: string, ownerId = 1) => ({ id, ownerId });

describe("collectionTiles", () => {
  it("作業中が無ければ、出された作品を並びのまま返す", () => {
    expect(
      collectionTiles<ReturnType<typeof entry>, ReturnType<typeof working>>(
        [entry("a"), entry("b")],
        []
      ).map((tile) => [tile.entry?.sketch.id ?? null, tile.working?.id ?? null])
    ).toEqual([
      ["a", null],
      ["b", null],
    ]);
  });

  it("出された作品が作業中なら 1 枚にまとめ、並びは変えない", () => {
    expect(
      collectionTiles([entry("a"), entry("b")], [working("b")]).map((tile) => [
        tile.entry?.sketch.id ?? null,
        tile.working?.id ?? null,
      ])
    ).toEqual([
      ["a", null],
      ["b", "b"],
    ]);
  });

  it("出されていない作業中の作品は、ライブの新しい順のまま先頭に置く", () => {
    expect(
      collectionTiles(
        [entry("a")],
        [working("x"), working("a"), working("y")]
      ).map((tile) => [tile.entry?.sketch.id ?? null, tile.working?.id ?? null])
    ).toEqual([
      [null, "x"],
      [null, "y"],
      ["a", "a"],
    ]);
  });

  it("出された作品が無くても、作業中の作品だけで並ぶ", () => {
    expect(collectionTiles([], [working("x")])).toEqual([
      { entry: null, working: working("x") },
    ]);
  });
});

describe("folderThumbnails", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);

  it("上限は 4 枚", () => {
    expect(FOLDER_THUMBNAIL_LIMIT).toBe(4);
  });

  it("0 枚なら何も出さず、残りも 0", () => {
    expect(folderThumbnails([])).toEqual({ shown: [], rest: 0 });
  });

  it("4 枚ちょうどなら全部出し、残りは 0", () => {
    expect(folderThumbnails(ids(4))).toEqual({ shown: ids(4), rest: 0 });
  });

  it("5 枚なら先頭の 4 枚を出し、残りは 1", () => {
    expect(folderThumbnails(ids(5))).toEqual({
      shown: ids(4),
      rest: 1,
    });
  });
});

describe("workingAuthorCount", () => {
  it("作業中が無ければ 0", () => {
    expect(workingAuthorCount([])).toBe(0);
  });

  it("同じ人の作品が 2 つ作業中でも 1 人と数える", () => {
    expect(
      workingAuthorCount([working("a", 1), working("b", 1), working("c", 2)])
    ).toBe(2);
  });
});

describe("workingInCollection", () => {
  const live = (
    id: string,
    options: {
      forkedFromSketchId?: string | null;
      auto?: boolean;
    } = {}
  ) => ({
    id,
    forkedFromSketchId: options.forkedFromSketchId ?? null,
    // 自動で立ったスタジオのライブ (ADR 0131 決定 8) か、作者が始めた公開のライブか。
    liveSince: options.auto === true ? null : 1000,
    studioLiveSince: options.auto === true ? 1000 : null,
    studioLiveAuto: options.auto === true,
  });
  const collection = (
    entryIds: readonly string[],
    shareWork: boolean,
    templateSketchId: string | null = null
  ) => ({
    collection: { templateSketchId, shareWork },
    entries: entryIds.map((id) => ({ sketch: { id } })),
  });

  it("このコレクションに出された作品と、雛形から派生した作品だけを選ぶ", () => {
    expect(
      workingInCollection(
        [
          live("a"),
          live("b"),
          live("c", { forkedFromSketchId: "t" }),
          live("d", { forkedFromSketchId: "u" }),
        ],
        collection(["a"], false, "t")
      ).map((s) => s.id)
    ).toEqual(["a", "c"]);
  });

  it("自動で立った回は、作業中を見せ合うコレクションでだけ選ぶ", () => {
    const sketches = [live("a", { auto: true })];
    expect(workingInCollection(sketches, collection(["a"], false))).toEqual([]);
    expect(
      workingInCollection(sketches, collection(["a"], true)).map((s) => s.id)
    ).toEqual(["a"]);
  });

  it("棚の上限 (8 件) で切らない", () => {
    const sketches = Array.from({ length: 12 }, (_, i) => live(`s${i}`));
    expect(
      workingInCollection(
        sketches,
        collection(
          sketches.map((s) => s.id),
          false
        )
      )
    ).toHaveLength(12);
  });
});

describe("createdCollectionId", () => {
  it("作った応答から id を読む", () => {
    expect(createdCollectionId({ collection: { id: "c1" } })).toBe("c1");
  });

  it("形が違えば null (読み直すだけにする)", () => {
    expect(createdCollectionId({})).toBeNull();
    expect(createdCollectionId({ collection: null })).toBeNull();
    expect(createdCollectionId({ collection: { id: 3 } })).toBeNull();
    expect(createdCollectionId({ collection: { id: "" } })).toBeNull();
    expect(createdCollectionId(null)).toBeNull();
  });
});

describe("tileShown (絞り込みのチップ)", () => {
  const workingOnly = { working: true, entry: false };
  const entryOnly = { working: false, entry: true };
  const both = { working: true, entry: true };

  it("すべてなら全部見せる", () => {
    for (const tile of [workingOnly, entryOnly, both]) {
      expect(tileShown("all", tile)).toBe(true);
    }
  });

  it("作業中なら作業中のタイルだけ (出された作品が作業中なら出る)", () => {
    expect(tileShown("working", workingOnly)).toBe(true);
    expect(tileShown("working", entryOnly)).toBe(false);
    expect(tileShown("working", both)).toBe(true);
  });

  it("出された作品なら出された作品だけ (まだ出していない作業中は出ない)", () => {
    expect(tileShown("entries", workingOnly)).toBe(false);
    expect(tileShown("entries", entryOnly)).toBe(true);
    expect(tileShown("entries", both)).toBe(true);
  });
});

describe("receivingChip (受付の札)", () => {
  const base = {
    deadlineAt: null as number | null,
    opensAt: null as number | null,
    closeAtDeadline: false,
    draft: false,
  };

  it("締切も開始も無ければ出さない", () => {
    expect(receivingChip(base, false, 100, "ja")).toBeNull();
  });

  it("締切の前は受付中 (いまの状態)", () => {
    expect(
      receivingChip({ ...base, deadlineAt: 200 }, false, 100, "ja")
    ).toEqual({
      label: "受付中",
      now: true,
    });
  });

  it("締切ちょうどはまだ過ぎていない", () => {
    expect(
      receivingChip({ ...base, deadlineAt: 100 }, false, 100, "ja")?.label
    ).toBe("受付中");
  });

  it("締切を過ぎ、止めない指定なら「締切を過ぎました」", () => {
    expect(
      receivingChip({ ...base, deadlineAt: 100 }, false, 101, "ja")
    ).toEqual({
      label: "締切を過ぎました",
      now: false,
    });
  });

  it("締切で止める指定なら「受付を終えました」", () => {
    expect(
      receivingChip(
        { ...base, deadlineAt: 100, closeAtDeadline: true },
        false,
        101,
        "ja"
      )?.label
    ).toBe("受付を終えました");
  });

  it("開始の前は「受付前」。受付を閉じたスタジオでは出さない", () => {
    const before = { ...base, opensAt: 200 };
    expect(receivingChip(before, false, 100, "ja")?.label).toBe("受付前");
    expect(receivingChip(before, true, 100, "ja")).toBeNull();
  });

  it("準備中や受付を閉じたスタジオでは「受付中」を出さない", () => {
    expect(
      receivingChip({ ...base, deadlineAt: 200, draft: true }, false, 100, "ja")
    ).toBeNull();
    expect(
      receivingChip({ ...base, deadlineAt: 200 }, true, 100, "ja")
    ).toBeNull();
  });
});
