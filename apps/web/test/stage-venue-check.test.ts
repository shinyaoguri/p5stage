import { describe, expect, it } from "vitest";
import { VenueHistory } from "../src/components/stages/venue-history";
import { project, type Optics } from "../src/lib/stages/calibrate";
import { doubtful } from "../src/lib/stages/venue-check";
import {
  cornersOf,
  standing,
  type Mark,
  type Piece,
  type Spot,
} from "../src/lib/stages/venue-fit";

const size = { width: 1920, height: 1080 };
const real: Optics = {
  pos: [0.35, 1.9, 2.3],
  rot: [-0.5, 0.14, 0.02],
  throwRatio: 1.35,
  shiftV: 0.1,
  ...size,
};
const boards: Piece = {
  kind: "corner",
  width: 0.7,
  depth: 0.6,
  height: 0.45,
  base: 0.7,
};
const parcel: Piece = {
  kind: "box",
  width: 0.26,
  depth: 0.16,
  height: 0.18,
  base: 0.7,
};
const home: Spot = { x: 0, z: 0, yaw: -Math.PI / 4 };
const there: Spot = { x: 0.02, z: 0.5, yaw: 0.3 };
const marksOf = (piece: number, shape: Piece, spot: Spot, list: number[]) =>
  list.map((corner): Mark => ({
    lamp: 0,
    piece,
    corner,
    px: project(real, standing(spot, cornersOf(shape)[corner]!))!,
  }));
const right = [
  ...marksOf(0, boards, home, [0, 1, 2, 3, 4, 5]),
  ...marksOf(1, parcel, there, [0, 1, 2, 3, 4, 5, 6]),
];
const pieces: Piece[] = [
  boards,
  { ...parcel, width: 1, free: ["width", "height", "depth"] },
];
const lamps = [{ ...size, throwRatio: 1.4, shiftV: 0, known: false }];
const go = async () => true;
const off = (at: number, by: number) =>
  right.map((m, i) =>
    i === at ? { ...m, px: [m.px[0] + by, m.px[1] - by] as Mark["px"] } : m
  );

describe("取り違えた角を見つける (#1480)", () => {
  it("合っていれば、どの角も疑わない", async () => {
    expect(await doubtful(pieces, lamps, right, go)).toEqual([]);
  });
  it.each([1, 3, 8, 12])("ずらした角 (%i 番目) を名指しする", async (at) => {
    const marks = off(at, 80);
    expect(await doubtful(pieces, lamps, marks, go)).toEqual([marks[at]]);
  });
  it("途中で角が動いたら、やめる", async () => {
    let left = 3;
    const stop = async () => left-- > 0;
    expect(await doubtful(pieces, lamps, off(3, 80), stop)).toEqual([]);
    expect(left).toBe(-1);
  });
});

describe("元に戻す (#1480)", () => {
  it("続けた動きは 1 回にまとめ、新しく変えたら、やり直しの先は消える", () => {
    const past = new VenueHistory<number>();
    let now = 0;
    const change = (n: number, key?: string) => {
      past.remember(() => now, key);
      now = n;
    };
    change(1, "drag");
    change(2, "drag");
    change(3);
    now = past.undo(now)!;
    expect(now).toBe(2);
    now = past.undo(now)!;
    expect(now).toBe(0);
    expect(past.undo(now)).toBeUndefined();
    now = past.redo(now)!;
    expect(now).toBe(2);
    change(9, "drag");
    expect(past.canRedo).toBe(false);
    expect(past.undo(now)).toBe(2);
  });
});
