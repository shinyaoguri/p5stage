/**
 * スタジオのページの「いま書いています」に並べる作品の選び方 (#534 / ADR 0090)。
 *
 * 所属者のライブ中の公開作品 (`listMemberLiveSketches`) のうち、**見ている人に見える
 * コレクション**に出された作品 (出した作品・主催のピック) と、そのコレクションの雛形から直に
 * 派生した作品だけを残す。スタジオと関わりの無い作品のライブは並べない。
 */

import { describe, expect, it } from "vitest";

import {
  loadStudioLive,
  pickStudioLive,
  STUDIO_LIVE_LIMIT,
} from "../src/lib/studios/live";

/** 選ぶのに要る形だけの作品。 */
const live = (id: string, forkedFromSketchId: string | null = null) => ({
  id,
  forkedFromSketchId,
  liveSince: 1000 as number | null,
  studioLiveSince: null as number | null,
  studioLiveAuto: false,
});

/** 選ぶのに要る形だけのコレクション (ページが見る人に合わせて絞った後のもの)。 */
const collection = (
  entryIds: readonly string[],
  templateSketchId: string | null = null,
  shareWork = false
) => ({
  collection: { templateSketchId, shareWork },
  entries: entryIds.map((id) => ({ sketch: { id } })),
});

describe("pickStudioLive", () => {
  it("見えるコレクションに出された作品を残す", () => {
    expect(
      pickStudioLive([live("a"), live("b")], [collection(["b"])], 8).map(
        (s) => s.id
      )
    ).toEqual(["b"]);
  });

  it("見えるコレクションの雛形から直に派生した作品を残す (まだ出していなくても)", () => {
    expect(
      pickStudioLive(
        [live("draft", "template"), live("other", "elsewhere")],
        [collection([], "template")],
        8
      ).map((s) => s.id)
    ).toEqual(["draft"]);
  });

  it("スタジオと関わりの無い作品・見えないコレクションの作品は残さない", () => {
    // 見えないコレクション (準備中・主催だけ) はページの側で既に落ちていて、ここには来ない。
    expect(pickStudioLive([live("a"), live("b", "t")], [], 8)).toEqual([]);
  });

  it("並びはそのまま (ライブの新しい順) で、上限で切る", () => {
    const sketches = ["c", "b", "a"].map((id) => live(id));
    expect(
      pickStudioLive(sketches, [collection(["a", "b", "c"])], 2).map(
        (s) => s.id
      )
    ).toEqual(["c", "b"]);
  });

  it("上限は棚の列 (8 列) に合わせる", () => {
    expect(STUDIO_LIVE_LIMIT).toBe(8);
  });
});

describe("loadStudioLive", () => {
  const throwingDb = {
    prepare: () => {
      throw new Error("問い合わせない");
    },
  } as unknown as D1Database;

  it("所属していない閲覧者には問い合わせずに null (誰が所属者かを外に出さない)", async () => {
    expect(
      await loadStudioLive(throwingDb, "studio", null, [], null)
    ).toBeNull();
  });

  it("並べる作品が無ければ null (欄ごと出さない)", async () => {
    const emptyDb = {
      prepare: () => ({
        bind: () => ({ all: () => Promise.resolve({ results: [] }) }),
      }),
    } as unknown as D1Database;
    expect(
      await loadStudioLive(emptyDb, "studio", "member", [], null)
    ).toBeNull();
  });
});
