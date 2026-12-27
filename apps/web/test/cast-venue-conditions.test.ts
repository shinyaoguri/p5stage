/**
 * 壁・床・箱・ディスプレイが混ざった会場での約束 (#1154 の完了条件)。画素になってからのことは
 * `e2e/cast-mapping.spec.ts` が見る。
 */

import {
  CAST_PLACED_VERSION,
  type CastPlacement,
  type Matrix34,
} from "@p5stage/shared";
import { describe, expect, it, vi } from "vitest";

import { buildVenue } from "../src/components/stages/venue-mesh";
import type { Optics } from "../src/lib/stages/calibrate";
import type { SolidDef, StageScene, Vec3 } from "../src/lib/stages/model";
import { seenIn, spread } from "../src/lib/stages/spread";
import { atSurface } from "../src/lib/stages/venue-view";
import { MappingEditor } from "../src/scripts/cast/mapping";

const HD = { width: 1920, height: 1080 };
const FRAME = { x: 0, y: 0, width: 1600, height: 900 };
const screen = (code: string, pos: Vec3): SolidDef => ({
  code,
  name: "ディスプレイ",
  kind: "plane",
  params: { w: 1.6, h: 0.9 },
  pixels: [1920, 1080],
  pos,
});
const eyeAt = ([x, , z]: Vec3): Optics => ({
  pos: [x, 1.2, z],
  rot: [-0.1, 0, 0],
  width: 1600,
  height: 900,
  throwRatio: 0.7,
  shiftV: 0,
});

/** 左上から斜めに照らし、手前に箱とディスプレイを置く。 */
const mixed = (seat: Vec3): StageScene => ({
  seat,
  solids: [
    {
      code: "W",
      name: "壁",
      kind: "plane",
      params: { w: 6, h: 3 },
      pos: [0, 1.5, 0],
    },
    {
      code: "F",
      name: "床",
      kind: "plane",
      params: { w: 6, h: 4 },
      pos: [0, 0, 2],
      rot: [-90, 0, 0],
    },
    {
      code: "B",
      name: "箱",
      kind: "box",
      params: { w: 0.8, h: 0.8, d: 0.8 },
      pos: [-0.6, 0.4, 1],
    },
    screen("S", [1, 0.9, 0.8]),
  ],
  projectors: [
    {
      pos: [-2.5, 2.8, 4],
      target: [0, 0.8, 0.5],
      ...HD,
      throwRatio: 0.9,
      mount: "左上",
    },
  ],
});
const PROJECTOR = 0;
const DISPLAY = 1;

const setUp = (scene = mixed([0, 0, 4])) => {
  const venue = buildVenue(scene, new Map());
  const editor = new MappingEditor(
    HD,
    venue.outputs.map(() => HD),
    vi.fn()
  );
  editor.setVenue(venue);
  editor.useSurfaces(true);
  return { venue, editor };
};
const spreadFrom = (seat: Vec3) => {
  const { venue, editor } = setUp();
  const eye = eyeAt(seat);
  const codes = seenIn(venue, eye, FRAME);
  expect(editor.spread(spread(venue, eye, HD, FRAME, codes))).toBe(true);
  return { venue, editor, codes };
};
const at = (m: Matrix34, [x, y, z]: Vec3) => {
  const row = (i: number) =>
    m[i]! * x + m[i + 1]! * y + m[i + 2]! * z + m[i + 3]!;
  return [row(0) / row(8), row(4) / row(8)] as const;
};

describe("壁・床・箱・ディスプレイが混ざった会場", () => {
  it("中央の客席から配ると全部の種類の面に届き、1 回で戻る", () => {
    const { editor, codes } = spreadFrom([0, 0, 4]);
    expect([...codes]).toEqual(expect.arrayContaining(["W", "F", "S"]));
    expect([...codes].some((code) => code.startsWith("B"))).toBe(true);
    expect(editor.layout(PROJECTOR).view!.draws.length).toBeGreaterThan(2);
    expect(editor.layout(DISPLAY).view!.draws).toHaveLength(1);
    editor.undo();
    expect(editor.mapping.placements).toEqual([]);
  });

  it("客席を左右に移しても、どの出力の絵も変わらない", () => {
    const { editor } = spreadFrom([0, 0, 4]);
    const before = [PROJECTOR, DISPLAY].map((i) => editor.layout(i));
    for (const x of [-2, 2]) {
      editor.setVenue(buildVenue(mixed([x, 0, 4]), new Map()));
      expect([PROJECTOR, DISPLAY].map((i) => editor.layout(i))).toEqual(before);
    }
  });

  it("箱へ映すのをやめても、箱は光を遮るものとして残り、壁の絵は変わらない", () => {
    const { venue, editor } = spreadFrom([0, 0, 4]);
    const wall = venue.surfaces.get("W")!.part;
    const drawnOn = (part: number) =>
      editor.layout(PROJECTOR).view!.draws.filter((draw) => draw.part === part);
    const before = drawnOn(wall);
    const boxes = [...venue.surfaces].filter(([code]) => code.startsWith("B"));
    for (const [code] of boxes) {
      editor.selectSurface(code);
      editor.toggleOutput(PROJECTOR);
    }
    for (const [, { part }] of boxes) expect(drawnOn(part)).toEqual([]);
    expect(drawnOn(wall)).toEqual(before);
    // 影は、配置とは別に渡す模型の形から付く。
    expect(editor.venue!.mesh).toBe(venue.mesh);
    for (const [, { part }] of boxes)
      expect(venue.mesh.parts[part]!.count).toBeGreaterThan(0);
  });

  it("プロジェクタのマスクも、ディスプレイの配置を隠すことも、相手の絵を変えない", () => {
    const { venue, editor } = spreadFrom([0, 0, 4]);
    const [projector, display] = [PROJECTOR, DISPLAY].map((i) =>
      editor.layout(i)
    );
    editor.selectOutput(PROJECTOR);
    editor.addMask();
    expect(editor.layout(PROJECTOR)).not.toEqual(projector);
    expect(editor.layout(DISPLAY)).toEqual(display);
    editor.undo();

    const onDisplay = editor.mapping.placements!.flatMap(
      ({ surface }, index) => (surface === "S" ? [index] : [])
    );
    editor.markPlacements(onDisplay, "hidden", true);
    expect(editor.layout(DISPLAY).view!.draws).toEqual([]);
    expect(editor.layout(PROJECTOR)).toEqual(projector);
    expect(editor.venue!.mesh.parts[venue.surfaces.get("S")!.part]).toEqual(
      venue.mesh.parts[venue.surfaces.get("S")!.part]
    );
  });
});

describe("横に並べた 2 画面", () => {
  // 幅 1.6 m の画面を、0.4 m 空けて並べる。
  const pair: StageScene = {
    seat: [0, 0, 4],
    solids: [screen("L", [-1, 1.2, 0]), screen("R", [1, 1.2, 0])],
    projectors: [],
  };
  const place = (placements: CastPlacement[]) => {
    const { venue, editor } = setUp(pair);
    expect(editor.spread(placements)).toBe(true);
    expect(editor.mapping.version).toBe(CAST_PLACED_VERSION);
    /** 画面の画素に、作品のどの点が出るか。 */
    return (output: number, px: number, py: number) => {
      const face = venue.surfaces.get(output === 0 ? "L" : "R")!;
      const { matrix, draws } = editor.layout(output).view!;
      const point = atSurface(face, {
        x: (px / 1920 - 0.5) * 1.6,
        y: (py / 1080 - 0.5) * 0.9,
      });
      expect(at(matrix, point)[0]).toBeCloseTo(px, 4);
      expect(at(matrix, point)[1]).toBeCloseTo(py, 4);
      expect(draws).toHaveLength(1);
      return at(draws[0]!.place, point);
    };
  };

  it("左右の半分を配ると、右端の次が左端になる", () => {
    const area = {
      topLeft: { x: -0.8, y: -0.45 },
      topRight: { x: 0.8, y: -0.45 },
      bottomRight: { x: 0.8, y: 0.45 },
      bottomLeft: { x: -0.8, y: 0.45 },
    };
    const half = { y: 0, width: 960, height: 1080 };
    const art = place([
      { surface: "L", source: { x: 0, ...half }, area },
      { surface: "R", source: { x: 960, ...half }, area },
    ]);
    expect(art(0, 0, 540)[0]).toBeCloseTo(0, 4);
    expect(art(0, 1920, 540)[0]).toBeCloseTo(960, 4);
    expect(art(1, 0, 540)[0]).toBeCloseTo(960, 4);
    expect(art(1, 1920, 540)[0]).toBeCloseTo(1920, 4);
  });

  it("視点から配ると、間の分を飛ばして斜線がつながる", () => {
    const { venue } = setUp(pair);
    // 幅 3.6 m がちょうど枠に入る所から、正面に見る。
    const eye: Optics = {
      ...eyeAt([0, 0, 3.6]),
      rot: [0, 0, 0],
      throwRatio: 1,
    };
    const art = place(spread(venue, eye, HD, FRAME, ["L", "R"]));
    const perMeter = 1920 / 3.6;
    // 会場の同じ高さ・同じ横幅は、どちらの画面でも作品の同じ長さになる。
    const middle = art(0, 960, 540);
    const across = art(1, 960, 540);
    expect(across[0] - middle[0]).toBeCloseTo(2 * perMeter, 3);
    expect(across[1]).toBeCloseTo(middle[1], 3);
    expect(art(1, 0, 540)[0] - art(0, 1920, 540)[0]).toBeCloseTo(
      0.4 * perMeter,
      3
    );
    // 1 本の斜線が、画面の間をまたいでも同じ傾きで続く。
    const [a, b, c] = [art(0, 0, 1080), art(0, 1920, 540), art(1, 1920, 0)];
    const at45 = (p: readonly [number, number], q: readonly [number, number]) =>
      (q[1] - p[1]) / 0.45 / perMeter;
    expect(at45(a, b)).toBeCloseTo(-1, 4);
    expect(at45(b, c)).toBeCloseTo(-1, 4);
  });
});
