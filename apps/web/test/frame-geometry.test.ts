/**
 * 枠の線と十字の座標 (#416、ADR 0064 追記「枠と十字の描き方」)。
 *
 * 見るのは、枠のある箱では十字の中心が線の中心に乗ること、枠の無い箱では十字が角
 * そのものに乗ること、端数の大きさでも丸めずに同じ座標で描くこと。
 */

import { describe, expect, it } from "vitest";

import { frameGeometry } from "../src/lib/ui/frame-geometry";

const TOKENS = { stroke: 1.5, cross: 13 };

describe("frameGeometry (枠のある箱)", () => {
  const geometry = frameGeometry(200, 100, { ...TOKENS, bordered: true });

  it("線は CSS の border と同じく箱の内側に引く (中心は縁から 0.75px)", () => {
    expect(geometry.lines.top?.from.y).toBe(0.75);
    expect(geometry.lines.left?.from.x).toBe(0.75);
    expect(geometry.lines.right?.from.x).toBe(199.25);
    expect(geometry.lines.bottom?.from.y).toBe(99.25);
  });

  it("十字の中心は線の中心 (線どうしの交点) に乗る", () => {
    expect(geometry.crosses["top-left"]).toEqual({ x: 0.75, y: 0.75 });
    expect(geometry.crosses["top-right"]).toEqual({ x: 199.25, y: 0.75 });
    expect(geometry.crosses["bottom-right"]).toEqual({ x: 199.25, y: 99.25 });
    expect(geometry.crosses["bottom-left"]).toEqual({ x: 0.75, y: 99.25 });
    expect(geometry.lines.top?.from.y).toBe(geometry.crosses["top-left"].y);
    expect(geometry.lines.left?.from.x).toBe(geometry.crosses["top-left"].x);
  });

  it("線は左上の角から伸び、右と下は右下の角で閉じる (角で欠けないよう線の半分だけ延ばす)", () => {
    expect(geometry.lines.top).toEqual({
      from: { x: 0, y: 0.75 },
      to: { x: 200, y: 0.75 },
    });
    expect(geometry.lines.left).toEqual({
      from: { x: 0.75, y: 0 },
      to: { x: 0.75, y: 100 },
    });
    expect(geometry.lines.right?.to).toEqual({ x: 199.25, y: 100 });
    expect(geometry.lines.bottom?.to).toEqual({ x: 200, y: 99.25 });
  });

  it("十字は中心から縦横に 13px (半分ずつ箱の内と外へ)", () => {
    expect(geometry.crossPaths["top-left"]).toBe(
      "M-5.75 0.75H7.25M0.75 -5.75V7.25"
    );
  });

  it("地は線の中心で囲まれた範囲に敷く", () => {
    expect(geometry.ground).toEqual({
      x: 0.75,
      y: 0.75,
      width: 198.5,
      height: 98.5,
    });
  });
});

describe("frameGeometry (枠の無い箱)", () => {
  const geometry = frameGeometry(400, 300, { ...TOKENS, bordered: false });

  it("十字は角そのものに乗り、線は引かない", () => {
    expect(geometry.crosses["top-left"]).toEqual({ x: 0, y: 0 });
    expect(geometry.crosses["bottom-right"]).toEqual({ x: 400, y: 300 });
    expect(geometry.lines).toEqual({});
    expect(geometry.ground).toEqual({ x: 0, y: 0, width: 400, height: 300 });
  });
});

describe("frameGeometry (端数の大きさ)", () => {
  it("端数を丸めず、線と十字を同じ座標で描く", () => {
    const geometry = frameGeometry(176.55, 55.05, {
      ...TOKENS,
      bordered: true,
    });
    expect(geometry.crosses["bottom-right"]).toEqual({ x: 175.8, y: 54.3 });
    expect(geometry.lines.right?.from.x).toBe(
      geometry.crosses["bottom-right"].x
    );
    expect(geometry.lines.bottom?.from.y).toBe(
      geometry.crosses["bottom-right"].y
    );
  });

  it("線の太さより小さい箱でも座標が裏返らない", () => {
    const geometry = frameGeometry(0, 0, { ...TOKENS, bordered: true });
    expect(geometry.ground.width).toBe(0);
    expect(geometry.ground.height).toBe(0);
  });
});
