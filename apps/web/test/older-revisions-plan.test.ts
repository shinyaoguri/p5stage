/**
 * 古い版をたどる判断 (#701 / ADR 0109 決定 3・6)。
 *
 * 約束は次のとおり。
 *
 * - Gist の一覧から並べるのは作品の顔 (錨) より古いコミットだけ。錨が見つからなければ何も出さない
 * - `?rev=` の SHA は、錨と同じかそれより古い位置に見つかったときだけ「ある」と答える
 *   (ここで「ある」と答えた SHA でしか GitHub の中身の API を呼ばない)
 * - 答えるのにページが足りなければ null (呼び出し側が次のページを読む)
 * - 台帳の窓は区切りで絞り、窓を使い切ったら窓の最古の下から Gist へ続ける
 */

import { describe, expect, it } from "vitest";

import type { GistCommit } from "../src/lib/github/gist-history";
import {
  locateCommit,
  pickFromWindow,
  pickOlderCommits,
} from "../src/lib/sketches/older-revisions-plan";

/** 新しい順のコミット。時刻は新しいほど大きい。 */
function commits(...revisions: string[]): GistCommit[] {
  return revisions.map((revision, index) => ({
    revision,
    committedAt: 1_000 - index,
  }));
}

const names = (list: readonly { revision: string }[]) =>
  list.map((entry) => entry.revision);

describe("pickOlderCommits", () => {
  // h1 h2 は編集の回の途中 (伏せている)、face が作品の顔。
  const list = commits("h1", "h2", "face", "o1", "o2", "o3");

  it("錨より新しいコミット (伏せている版) を並べない", () => {
    const older = pickOlderCommits(list, true, "face", null, 10);
    expect(names(older?.entries ?? [])).toEqual(["o1", "o2", "o3"]);
    expect(older?.more).toBe(false);
  });

  it("before が伏せている版でも、錨の下から並べる", () => {
    const older = pickOlderCommits(list, true, "face", "h1", 10);
    expect(names(older?.entries ?? [])).toEqual(["o1", "o2", "o3"]);
  });

  it("before の下から並べる (before 自身は含めない)", () => {
    const older = pickOlderCommits(list, true, "face", "o1", 10);
    expect(names(older?.entries ?? [])).toEqual(["o2", "o3"]);
  });

  it("limit ちょうどで埋まれば、残りがあっても無くてもそこで止める", () => {
    const exact = pickOlderCommits(list, true, "face", null, 3);
    expect(names(exact?.entries ?? [])).toEqual(["o1", "o2", "o3"]);
    expect(exact?.more).toBe(false);

    const fewer = pickOlderCommits(list, true, "face", null, 2);
    expect(names(fewer?.entries ?? [])).toEqual(["o1", "o2"]);
    expect(fewer?.more).toBe(true);
  });

  it("limit で埋まったら、まだ読んでいないページを読まずに「続きがある」と答える", () => {
    const older = pickOlderCommits(list, false, "face", null, 3);
    expect(names(older?.entries ?? [])).toEqual(["o1", "o2", "o3"]);
    expect(older?.more).toBe(true);
  });

  it("埋まらず続きのページがあるなら、次のページを求める (null)", () => {
    expect(pickOlderCommits(list, false, "face", null, 4)).toBeNull();
  });

  it("錨がまだ見つからなければ次のページを求め、最後まで無ければ何も並べない", () => {
    const without = commits("h1", "h2", "o1");
    expect(pickOlderCommits(without, false, "face", null, 10)).toBeNull();
    expect(pickOlderCommits(without, true, "face", null, 10)).toEqual({
      entries: [],
      more: false,
    });
  });

  it("before が最後まで見つからなければ何も並べない", () => {
    expect(pickOlderCommits(list, true, "face", "zzz", 10)).toEqual({
      entries: [],
      more: false,
    });
    expect(pickOlderCommits(list, false, "face", "zzz", 10)).toBeNull();
  });

  it("ページの境目で重なった版は 1 つにまとめる", () => {
    const overlapping = [
      ...commits("face", "o1", "o2"),
      ...commits("o2", "o3"),
    ];
    const older = pickOlderCommits(overlapping, true, "face", null, 10);
    expect(names(older?.entries ?? [])).toEqual(["o1", "o2", "o3"]);
  });

  it("Gist のコミット時刻を版の時刻として返す", () => {
    const older = pickOlderCommits(list, true, "face", "o2", 10);
    expect(older?.entries).toEqual([{ revision: "o3", createdAt: 995 }]);
  });
});

describe("locateCommit", () => {
  const list = commits("h1", "face", "o1", "o2");

  it("錨より古い位置にある SHA を見つける", () => {
    expect(locateCommit(list, true, "face", "o2")).toEqual({
      kind: "found",
      entry: { revision: "o2", createdAt: 997 },
    });
  });

  it("錨そのものは開ける", () => {
    expect(locateCommit(list, true, "face", "face")?.kind).toBe("found");
  });

  it("錨より新しい SHA (伏せている版) は無いと答える", () => {
    expect(locateCommit(list, true, "face", "h1")).toEqual({ kind: "absent" });
  });

  it("一覧に無い SHA は、最後まで読んで無いと答える", () => {
    expect(locateCommit(list, false, "face", "zzz")).toBeNull();
    expect(locateCommit(list, true, "face", "zzz")).toEqual({
      kind: "absent",
    });
  });

  it("錨が一覧に無ければ、どの SHA も開かない", () => {
    const without = commits("o1", "o2");
    expect(locateCommit(without, true, "face", "o1")).toEqual({
      kind: "absent",
    });
  });
});

describe("pickFromWindow", () => {
  // 台帳の窓 (新しい順)。時刻は台帳に載った時刻。
  const window = [
    { revision: "w1", createdAt: 50 },
    { revision: "w2", createdAt: 40 },
    { revision: "w3", createdAt: 30 },
    { revision: "w4", createdAt: 20 },
  ];

  it("before が窓に無ければ Gist から続ける", () => {
    expect(pickFromWindow(window, "zzz", 10, undefined)).toEqual({
      kind: "outside",
    });
  });

  it("窓の中で limit が埋まれば Gist へ行かない", () => {
    const pick = pickFromWindow(window, "w1", 2, undefined);
    expect(pick).toEqual({
      kind: "window",
      entries: [
        { revision: "w2", createdAt: 40 },
        { revision: "w3", createdAt: 30 },
      ],
      continueBelow: undefined,
    });
  });

  it("窓を使い切ったら、窓の最古の下から Gist へ続ける", () => {
    const pick = pickFromWindow(window, "w2", 10, undefined);
    expect(pick.kind === "window" && names(pick.entries)).toEqual(["w3", "w4"]);
    expect(pick.kind === "window" && pick.continueBelow).toBe("w4");
  });

  it("窓の最古が before なら、窓からは何も出さずに Gist へ続ける", () => {
    expect(pickFromWindow(window, "w4", 10, undefined)).toEqual({
      kind: "window",
      entries: [],
      continueBelow: "w4",
    });
  });

  it("区切りより後に載った版は並べないが、窓の境目は絞る前の行で決める", () => {
    const pick = pickFromWindow(window, null, 10, 30);
    expect(pick.kind === "window" && names(pick.entries)).toEqual(["w3", "w4"]);
    expect(pick.kind === "window" && pick.continueBelow).toBe("w4");
  });

  it("区切りが一度も付いていなければ窓からは何も並べない", () => {
    const pick = pickFromWindow(window, null, 10, null);
    expect(pick.kind === "window" && pick.entries).toEqual([]);
  });

  it("窓が空なら錨のすぐ下から (continueBelow が null)", () => {
    expect(pickFromWindow([], null, 10, undefined)).toEqual({
      kind: "window",
      entries: [],
      continueBelow: null,
    });
  });
});
