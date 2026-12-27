/** 決めた視点から、複数の投影面へまとめて配る計算 (#1400)。 */

import {
  invertHomography,
  isConvexQuad,
  parseCastPlacement,
  quadHomography,
  transformPoint,
  type CastPlacement,
  type Rect,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import { exhibition } from "../../../e2e/stage-example";
import { buildVenue } from "../src/components/stages/venue-mesh";
import { project, type Optics } from "../src/lib/stages/calibrate";
import type { SolidDef } from "../src/lib/stages/model";
import { seenIn, spread } from "../src/lib/stages/spread";
import {
  atSurface,
  orbitFrom,
  orbitOptics,
  pick,
  type Venue,
} from "../src/lib/stages/venue-view";

const HD = { width: 1920, height: 1080 };
const eye = (over: Partial<Optics> = {}): Optics => ({
  pos: [0.3, 1.2, 2.6],
  rot: [-0.15, 0, 0],
  width: 1600,
  height: 900,
  throwRatio: 0.8,
  shiftV: 0,
  ...over,
});
const FRAME: Rect = { x: 160, y: 90, width: 1280, height: 720 };

/** 配置が作品のどこを映すかを、四隅の対応から求める。範囲の外なら null。 */
function shownAt({ source, area }: CastPlacement, x: number, y: number) {
  const back = invertHomography(quadHomography(area)!)!;
  const { x: u, y: v } = transformPoint(back, { x, y })!;
  if (Math.min(u, v) < -1e-6 || Math.max(u, v) > 1 + 1e-6) return null;
  return [source.x + u * source.width, source.y + v * source.height] as const;
}

/** 面の上のどの点も、視点の絵の同じ所に当てた作品の点を映すことを確かめる。 */
function expectJoined(
  venue: Venue,
  camera: Optics,
  frame: Rect,
  placements: CastPlacement[]
): number {
  let checked = 0;
  for (const [code, face] of venue.surfaces) {
    const own = placements.filter(({ surface }) => surface === code);
    if (own.length === 0) continue;
    for (let i = 0; i < 400; i += 1) {
      const x = (((i % 20) + 0.5) / 20 - 0.5) * face.width;
      const y = ((Math.floor(i / 20) + 0.5) / 20 - 0.5) * face.height;
      const pixel = project(camera, atSurface(face, { x, y }));
      // 四角い面だけでなく、視点から見えない所も除く。
      if (pixel === null || pick(venue, camera, pixel) !== code) continue;
      const art = [
        ((pixel[0] - frame.x) / frame.width) * HD.width,
        ((pixel[1] - frame.y) / frame.height) * HD.height,
      ] as const;
      if (art[0] < 0 || art[1] < 0 || art[0] > HD.width || art[1] > HD.height)
        continue;
      const shown = own.flatMap((one) => shownAt(one, x, y) ?? []);
      expect(shown.length, `${code} (${x}, ${y})`).toBeGreaterThan(0);
      expect(shown[0]!).toBeCloseTo(art[0], 2);
      expect(shown[1]!).toBeCloseTo(art[1], 2);
      checked += 1;
    }
  }
  return checked;
}

describe("視点からまとめて配る", () => {
  it("壁・床・箱をまたいでも、視点から見て 1 枚につながる", () => {
    const venue = buildVenue(exhibition, new Map());
    const camera = eye();
    const codes = seenIn(venue, camera, FRAME);
    expect([...codes]).toEqual(expect.arrayContaining(["奥", "床"]));
    const placements = spread(venue, camera, HD, FRAME, codes);
    expect(new Set(placements.map(({ surface }) => surface))).toEqual(codes);
    expect(expectJoined(venue, camera, FRAME, placements)).toBeGreaterThan(200);
    for (const placement of placements) {
      expect(isConvexQuad(placement.area)).toBe(true);
      expect(parseCastPlacement(placement, HD)).toEqual(placement);
    }
  });

  it("正面の壁の全体を囲めば、作品の全体が面いっぱいに置かれる", () => {
    const solids: SolidDef[] = [
      {
        code: "W",
        name: "壁",
        kind: "plane",
        params: { w: 4, h: 2.25 },
        pos: [0, 1, 0],
      },
    ];
    const venue = buildVenue({ ...exhibition, solids }, new Map());
    const camera = eye({
      pos: [0, 1, 4],
      rot: [0, 0, 0],
      throwRatio: 1,
    });
    const [placement, ...rest] = spread(
      venue,
      camera,
      HD,
      { x: 0, y: 0, width: 1600, height: 900 },
      ["W"]
    );
    expect(rest).toEqual([]);
    expect(placement!.source).toEqual({ x: 0, y: 0, ...HD });
    expect(placement!.area.topLeft.x).toBeCloseTo(-2, 6);
    expect(placement!.area.bottomRight.y).toBeCloseTo(1.125, 6);
  });

  it("視点の足元まで続く床と、横を通り過ぎる壁も、見えている所は欠けない", () => {
    const venue = buildVenue(exhibition, new Map());
    // 傾けて見下ろすので、囲んだ四角の隅は視点の後ろへ回りうる。
    for (const rot of [
      [-0.7, 0.9, 0],
      [-0.9, 0.5, 0.4],
      [0.1, 1.2, 0],
    ] as [number, number, number][]) {
      const camera = eye({ rot, throwRatio: 0.4 });
      const frame = { x: 0, y: 0, width: 1600, height: 900 };
      const codes = seenIn(venue, camera, frame);
      const placements = spread(venue, camera, HD, frame, codes);
      expect(placements.length).toBeLessThanOrEqual(codes.size * 8);
      expect(expectJoined(venue, camera, frame, placements)).toBeGreaterThan(
        50
      );
    }
  });

  it("裏を向いた面・囲みの外の面・模型に無い面には置かない", () => {
    const venue = buildVenue(exhibition, new Map());
    const behind = eye({ pos: [0, 1.5, -8], rot: [0, Math.PI, 0] });
    expect(spread(venue, behind, HD, FRAME, ["奥", "X"])).toEqual([]);
    const corner = { x: 0, y: 0, width: 16, height: 9 };
    expect(spread(venue, eye(), HD, corner, ["床"])).toEqual([]);
  });

  it("見回し始めの目からでも配れる", () => {
    const venue = buildVenue(exhibition, new Map());
    const camera = orbitOptics(orbitFrom(venue, exhibition.seat), {
      width: 1600,
      height: 900,
    });
    const codes = seenIn(venue, camera, FRAME);
    const placements = spread(venue, camera, HD, FRAME, codes);
    expect(expectJoined(venue, camera, FRAME, placements)).toBeGreaterThan(200);
  });
});
