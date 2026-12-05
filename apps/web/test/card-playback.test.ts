/**
 * カードのホバー再生の置き方 (UI 刷新 U-3 / ADR 0040)。
 *
 * 守るのは「**動かしたときに静止画と同じ範囲が見える**」こと。静止画は canvas を
 * 4:3 の枠に `object-fit: cover` で切り揃えたものなので、canvas の中心が枠の中心に来て、
 * 短い方の辺が枠いっぱいになっていればよい。
 */

import { describe, expect, it } from "vitest";

import { playbackFrame } from "../src/lib/sketches/card-playback";

const BOX = { width: 320, height: 240 };

/** 置いた後の canvas の矩形 (枠の左上が原点)。小数の誤差は 1e-6 で丸める。 */
function placedCanvas(
  frame: ReturnType<typeof playbackFrame>,
  canvas: { x: number; y: number; width: number; height: number }
) {
  const round = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
  return {
    left: round(frame.x + canvas.x * frame.scale),
    top: round(frame.y + canvas.y * frame.scale),
    right: round(frame.x + (canvas.x + canvas.width) * frame.scale),
    bottom: round(frame.y + (canvas.y + canvas.height) * frame.scale),
  };
}

describe("playbackFrame", () => {
  it("見え方が無ければカードの大きさのまま動かす", () => {
    expect(playbackFrame(BOX, null)).toEqual({
      width: 320,
      height: 240,
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it("画面いっぱいのスケッチは、撮ったときの文書の大きさで作って縮める", () => {
    const canvas = { x: 0, y: 0, width: 1280, height: 960 };
    const frame = playbackFrame(BOX, {
      viewport: { width: 1280, height: 960 },
      canvas,
    });

    // windowWidth が撮ったときと同じになる大きさ。
    expect(frame.width).toBe(1280);
    expect(frame.height).toBe(960);
    expect(frame.scale).toBe(0.25);
    expect(placedCanvas(frame, canvas)).toEqual({
      left: 0,
      top: 0,
      right: 320,
      bottom: 240,
    });
  });

  it("正方形の canvas は枠の幅いっぱいにして、上下を中央で切る (cover)", () => {
    const canvas = { x: 0, y: 0, width: 400, height: 400 };
    const frame = playbackFrame(BOX, {
      viewport: { width: 900, height: 700 },
      canvas,
    });

    expect(frame.scale).toBe(0.8);
    const placed = placedCanvas(frame, canvas);
    expect(placed.left).toBe(0);
    expect(placed.right).toBe(320);
    // 320 の正方形を 240 の高さに中央揃え — 上下 40 ずつはみ出す。
    expect(placed.top).toBe(-40);
    expect(placed.bottom).toBe(280);
  });

  it("文書の途中にある canvas も、その canvas が枠に来るように動かす", () => {
    const canvas = { x: 8, y: 8, width: 200, height: 150 };
    const frame = playbackFrame(BOX, {
      viewport: { width: 1000, height: 800 },
      canvas,
    });

    expect(frame.width).toBe(1000);
    expect(placedCanvas(frame, canvas)).toEqual({
      left: 0,
      top: 0,
      right: 320,
      bottom: 240,
    });
  });

  it("文書より大きい固定の canvas は、はみ出した分まで文書を広げる", () => {
    const canvas = { x: 0, y: 0, width: 1600, height: 1200 };
    const frame = playbackFrame(BOX, {
      viewport: { width: 800, height: 600 },
      canvas,
    });

    expect(frame.width).toBe(1600);
    expect(frame.height).toBe(1200);
    expect(placedCanvas(frame, canvas)).toEqual({
      left: 0,
      top: 0,
      right: 320,
      bottom: 240,
    });
  });

  it("枠の大きさが測れなければカードの大きさに倒す", () => {
    expect(
      playbackFrame(
        { width: 0, height: 0 },
        {
          viewport: { width: 800, height: 600 },
          canvas: { x: 0, y: 0, width: 400, height: 400 },
        }
      )
    ).toMatchObject({ scale: 1, x: 0, y: 0 });
  });
});
