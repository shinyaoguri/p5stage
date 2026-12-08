/**
 * 開いたままの一覧から、終わったライブの印を外す判断 (#428)。
 *
 * 約束は「もう無い作品の印は外す」と「迷ったら外さない」の 2 つ。配信中の作品から
 * 印を外すと「ライブ」が嘘になるので、応答が載り切っていないときや形が違うときは
 * 何も外さないことをここで固定する。
 */

import { describe, expect, it } from "vitest";

import { liveSketchIdsBody, marksToClear } from "../src/lib/live/live-marks";

describe("marksToClear", () => {
  it("応答に無い作品の印を外し、ある作品の印は残す", () => {
    const clear = marksToClear(["ended", "still"], {
      ids: ["still", "other"],
      complete: true,
    });

    expect([...clear]).toEqual(["ended"]);
  });

  it("ライブ中の作品が 1 件も無ければ、すべての印を外す", () => {
    const clear = marksToClear(["a", "b"], { ids: [], complete: true });

    expect([...clear].sort()).toEqual(["a", "b"]);
  });

  it("応答が載り切っていなければ (complete: false) 何も外さない", () => {
    const clear = marksToClear(["maybe"], { ids: ["other"], complete: false });

    expect(clear.size).toBe(0);
  });

  it.each([
    ["null", null],
    ["配列", ["a"]],
    ["ids が無い", { complete: true }],
    ["complete が無い", { ids: [] }],
    ["ids に文字列でない値", { ids: [1], complete: true }],
  ])("応答の形が違えば (%s) 何も外さない", (_, body) => {
    expect(marksToClear(["a"], body).size).toBe(0);
  });
});

describe("liveSketchIdsBody", () => {
  it("上限以内なら、すべて載せて complete にする", () => {
    expect(liveSketchIdsBody(["a", "b"], 2)).toEqual({
      ids: ["a", "b"],
      complete: true,
    });
  });

  it("上限を超えたら、上限まで載せて complete にしない", () => {
    expect(liveSketchIdsBody(["a", "b", "c"], 2)).toEqual({
      ids: ["a", "b"],
      complete: false,
    });
  });
});
