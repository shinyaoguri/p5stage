/**
 * 立体のロゴの形の規則 (#1221 / ADR 1221)。
 *
 * 形は種から毎回作るので、見本と突き合わせることはできない。どの種でも、組み替えのどの瞬間でも、
 * 「正面は 5・真上は p」が崩れないことを多数の種で縛る。
 */

import { describe, expect, it } from "vitest";

import {
  countCubes,
  cubeSize,
  depthAt,
  LEG_NEAR,
  LEG_RIGHT,
  LOGO_NEAR,
  LOGO_ORIGIN,
  logoCells,
  makeLogoForm,
  MAX_CUBES,
  planMoves,
  type LogoDetail,
} from "../src/lib/home/logo-form";

const SEEDS = Array.from({ length: 400 }, (_, i) => i * 7919 + 1);
const DETAILS: readonly LogoDetail[] = [1, 2, 4];
const EPSILON = 1e-6;

/** 立方体が、真上から見て p の外形 (膨らみの正方形と脚) に収まっているか。 */
function insideP(detail: LogoDetail, col: number, depth: number): boolean {
  const size = cubeSize(detail);
  const left = LOGO_ORIGIN + col * size;
  const near = LOGO_NEAR - depth * size;
  const limit = left + size <= LEG_RIGHT + EPSILON ? LEG_NEAR : LOGO_NEAR;
  return (
    left >= LOGO_ORIGIN - EPSILON &&
    left + size <= LOGO_NEAR + EPSILON &&
    near - size >= LOGO_ORIGIN - EPSILON &&
    near <= limit + EPSILON
  );
}

const keys = (cells: readonly { col: number; row: number }[]): string[] => [
  ...new Set(cells.map(({ col, row }) => `${col},${row}`)),
];

describe("5 のマス", () => {
  it("いちばん粗いとき、4 × 5 のマスで 5 を描く", () => {
    const on = new Set(keys(logoCells(1)));
    const rows = [4, 3, 2, 1, 0].map((row) =>
      [0, 1, 2, 3].map((col) => (on.has(`${col},${row}`) ? "#" : ".")).join("")
    );
    expect(rows).toEqual(["####", "#...", "####", "...#", "####"]);
  });

  it("細かくしても同じ 5 になる", () => {
    for (const detail of DETAILS) {
      const coarse = logoCells(detail).map(({ col, row }) => ({
        col: Math.floor(col / detail),
        row: Math.floor(row / detail),
      }));
      expect(keys(coarse).sort()).toEqual(keys(logoCells(1)).sort());
      expect(logoCells(detail)).toHaveLength(14 * detail * detail);
    }
  });
});

describe("makeLogoForm", () => {
  const forms = SEEDS.map(makeLogoForm);

  it("どの種でも、5 のすべてのマスに 1 個以上ある (正面が 5)", () => {
    for (const form of forms) {
      expect(form.cells).toEqual(logoCells(form.detail));
      expect(form.lanes).toHaveLength(form.cells.length);
      expect(form.lanes.every((lane) => lane.length > 0)).toBe(true);
    }
  });

  it("どの種でも、p の平面からはみ出さない (真上が p)", () => {
    for (const { detail, cells, lanes } of forms) {
      const outside = cells.filter(({ col }, i) =>
        lanes[i]?.some((depth) => !insideP(detail, col, depth))
      );
      expect(outside).toEqual([]);
    }
  });

  it("同じ場所に 2 個置かず、用意した上限を超えない", () => {
    for (const form of forms) {
      for (const lane of form.lanes) {
        expect(new Set(lane).size).toBe(lane.length);
      }
      expect(countCubes(form)).toBeLessThanOrEqual(MAX_CUBES);
    }
  });

  it("同じ種からは同じ形、違う種からは違う形ができる", () => {
    expect(makeLogoForm(12345)).toEqual(makeLogoForm(12345));
    const shapes = new Set(forms.map(({ lanes }) => JSON.stringify(lanes)));
    expect(shapes.size).toBe(forms.length);
  });

  it("細かさも個数も、種によって大きく変わる", () => {
    expect(new Set(forms.map(({ detail }) => detail)).size).toBe(3);
    const counts = forms.map(countCubes);
    expect(Math.min(...counts)).toBeLessThan(40);
    expect(Math.max(...counts)).toBeGreaterThan(1500);
    expect(new Set(counts).size).toBeGreaterThan(200);
  });
});

describe("planMoves", () => {
  const pairs = SEEDS.slice(1, 120).map(
    (seed, i) => [makeLogoForm(SEEDS[i] ?? 0), makeLogoForm(seed)] as const
  );

  it("組み替えのどの瞬間も、5 のマスは埋まり、p からはみ出さない", () => {
    for (const [from, to] of pairs) {
      const { detail, moves } = planMoves(from, to);
      expect(keys(moves)).toHaveLength(logoCells(detail).length);
      expect(moves.length).toBeLessThanOrEqual(MAX_CUBES);
      for (const progress of [0, 0.2, 0.45, 0.7, 1]) {
        const outside = moves.filter(
          (move) => !insideP(detail, move.col, depthAt(move, progress))
        );
        expect(outside).toEqual([]);
      }
    }
  });

  it("前の形から始まり、次の形で終わる", () => {
    const occupied = (
      detail: LogoDetail,
      cubes: readonly { col: number; row: number; depth: number }[]
    ): number => {
      // 細かさが違っても比べられるよう、最も細かい立方体の数で数える
      const unit = (4 / detail) ** 3;
      const seen = new Set(cubes.map((c) => `${c.col},${c.row},${c.depth}`));
      return seen.size * unit;
    };
    for (const [from, to] of pairs) {
      const { detail, moves } = planMoves(from, to);
      const at = (progress: number) =>
        moves.map((move) => ({ ...move, depth: depthAt(move, progress) }));
      expect(occupied(detail, at(0))).toBe(
        countCubes(from) * (4 / from.detail) ** 3
      );
      expect(occupied(detail, at(1))).toBe(
        countCubes(to) * (4 / to.detail) ** 3
      );
    }
  });

  it("同じマスの立方体は、途中で追い越さない", () => {
    for (const [from, to] of pairs.slice(0, 40)) {
      const { moves } = planMoves(from, to);
      for (const progress of [0.3, 0.5, 0.8]) {
        for (let i = 1; i < moves.length; i++) {
          const [a, b] = [moves[i - 1], moves[i]];
          if (!a || !b || a.col !== b.col || a.row !== b.row) continue;
          expect(depthAt(a, progress)).toBeLessThanOrEqual(
            depthAt(b, progress) + EPSILON
          );
        }
      }
    }
  });
});
