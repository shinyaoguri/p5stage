/** 投影面ごとの配置の編集 (#1398)。 */

import { parseCastMapping, rectQuad, type Quad } from "@p5stage/shared";
import { describe, expect, it, vi } from "vitest";

import { buildVenue } from "../src/components/stages/venue-mesh";
import {
  atSurface,
  frontView,
  orbitFrom,
  orbitOptics,
  pick,
  roamView,
} from "../src/lib/stages/venue-view";
import { project } from "../src/lib/stages/calibrate";
import { MappingEditor } from "../src/scripts/cast/mapping";
import { poseOf, posed, scaled, shifted } from "../src/scripts/cast/placement";
import { exhibition } from "../../../e2e/stage-example";

const HD = { width: 1920, height: 1080 };
const area = rectQuad({ x: -1, y: -0.5, width: 2, height: 1 });
const near = (quad: Quad, other: Quad) => {
  for (const corner of Object.keys(quad) as (keyof Quad)[]) {
    expect(quad[corner].x).toBeCloseTo(other[corner].x, 6);
    expect(quad[corner].y).toBeCloseTo(other[corner].y, 6);
  }
};
const setUp = () => {
  const onChange = vi.fn();
  const editor = new MappingEditor(HD, [HD], onChange);
  editor.setVenue(buildVenue(exhibition, new Map()));
  editor.useSurfaces(true);
  return { editor, onChange };
};

describe("面の上の四隅", () => {
  it("数値で指定した所だけが変わる", () => {
    const next = poseOf(posed(area, { x: 0.3, angle: 30 }));
    expect(next.x).toBeCloseTo(0.3);
    expect(next.y).toBeCloseTo(0);
    expect(next.angle).toBeCloseTo(30);
    expect([next.width, next.height]).toEqual([
      expect.closeTo(2, 6),
      expect.closeTo(1, 6),
    ]);
    // 右回りが正。右上の隅は下がる。
    expect(posed(area, { angle: 30 }).topRight.y).toBeGreaterThan(-0.5);
    near(posed(posed(area, { angle: 30 }), { angle: 0 }), area);
    expect(poseOf(posed(area, { width: -3 })).width).toBeGreaterThan(0);
  });

  it("隅を引くと、向かいの隅を動かさず、縦横比を保つ", () => {
    const big = scaled(area, "bottomRight", { x: 3, y: 1.5 });
    near(big, rectQuad({ x: -1, y: -0.5, width: 4, height: 2 }));
    const flipped = scaled(area, "bottomRight", { x: -9, y: -9 });
    expect(poseOf(flipped).width).toBeGreaterThan(0);
    near(shifted(area, { x: 1, y: 0 }), posed(area, { x: 1 }));
  });
});

describe("配置の編集", () => {
  it("面を選んで置くと、その面いっぱいに縦横比を保って入る", () => {
    const { editor } = setUp();
    editor.selectSurface("A前");
    expect(editor.placement).toBeNull();
    editor.place();
    expect(editor.placement).toMatchObject({
      surface: "A前",
      source: { x: 0, y: 0, ...HD },
    });
    const { width, height } = poseOf(editor.placement!.area);
    expect([width, height]).toEqual([
      expect.closeTo(1.2),
      expect.closeTo((1.2 * 9) / 16),
    ]);
    expect(parseCastMapping(editor.mapping)).toEqual(editor.mapping);
  });

  it("作品の範囲と面の上の位置は、別々に変わる", () => {
    const { editor } = setUp();
    editor.selectSurface("奥");
    editor.place();
    const before = editor.placement!;
    editor.changePlacement({ source: { x: 960, width: 5000 } });
    expect(editor.placement!.source).toEqual({
      ...HD,
      x: 960,
      y: 0,
      width: 960,
    });
    expect(editor.placement!.area).toEqual(before.area);
    const { source } = editor.placement!;
    editor.changePlacement({ area: shifted(before.area, { x: 0.5, y: 0 }) });
    expect(editor.placement!.source).toEqual(source);
    // 潰れる形にはしない。
    const kept = editor.placement;
    editor.changePlacement({
      area: { ...before.area, topLeft: before.area.bottomRight },
    });
    expect(editor.placement).toEqual(kept);
  });

  it("ドラッグの間の変更は 1 回で戻り、やり直せる", () => {
    const { editor } = setUp();
    editor.selectSurface("奥");
    editor.place();
    const start = editor.mapping;
    editor.startGesture();
    for (let i = 0; i < 5; i += 1)
      editor.changePlacement({
        area: shifted(editor.placement!.area, { x: 0.1, y: 0 }),
      });
    editor.endGesture();
    const moved = editor.mapping;
    editor.changePlacement({ source: { width: 100 } });
    editor.undo();
    expect(editor.mapping).toBe(moved);
    editor.undo();
    expect(editor.mapping).toBe(start);
    editor.redo();
    expect(editor.mapping).toBe(moved);
    editor.setFit("cover");
    expect(editor.canRedo).toBe(false);
  });

  it("置いたことを戻すと、選んでいた配置も外れる。最初まで戻ると手で置く形になる", () => {
    const { editor } = setUp();
    editor.selectSurface("奥");
    editor.place();
    editor.undo();
    expect([editor.placed, editor.surface]).toEqual([null, "奥"]);
    editor.undo();
    expect(editor.onSurfaces).toBe(false);
    expect(editor.canUndo).toBe(false);
  });

  it("手で置く形に戻しても、置いてあった面は残っていて、版 2 で書く", () => {
    const editor = new MappingEditor(HD, [HD], () => undefined);
    editor.movePoint({ x: 300, y: 200 });
    const before = editor.mapping;
    editor.useSurfaces(true);
    expect(editor.mapping.version).toBe(3);
    editor.useSurfaces(false);
    expect(editor.mapping).toEqual(before);
  });

  it("出力の四隅は補正になり、面の配置と手で置いた面を変えない", () => {
    const { editor } = setUp();
    const { faces } = editor.mapping.outputs[0]!;
    editor.movePoint({ x: 100, y: 50 });
    const [output] = editor.mapping.outputs;
    expect(output!.correction!.topLeft).toEqual({ x: 100, y: 50 });
    expect(output!.faces).toEqual(faces);
    editor.addFace();
    editor.removeItem();
    expect(editor.output.faces).toHaveLength(1);
    editor.resetQuad();
    expect(editor.mapping.outputs[0]!.correction).toBeUndefined();
    editor.addMask();
    expect(editor.mapping.outputs[0]!.masks).toHaveLength(1);
  });

  it("配置の無い保存を開くと、前の配置を引き継がない。履歴も消える", () => {
    const { editor } = setUp();
    const plain = new MappingEditor(HD, [HD], () => undefined).mapping;
    editor.selectSurface("奥");
    editor.place();
    editor.open(plain);
    expect(editor.onSurfaces).toBe(false);
    expect(editor.canUndo).toBe(false);
    expect(editor.placement).toBeNull();
  });
});

describe("会場を見回す絵", () => {
  const venue = buildVenue(exhibition, new Map());
  const camera = orbitOptics(orbitFrom(venue, exhibition.seat), HD);

  it("最初の位置から、どの面の中央も枠に入る", () => {
    for (const { center } of venue.surfaces.values()) {
      const at = project(camera, center)!;
      expect(at[0]).toBeGreaterThan(0);
      expect(at[0]).toBeLessThan(HD.width);
      expect(at[1]).toBeGreaterThan(0);
      expect(at[1]).toBeLessThan(HD.height);
    }
  });

  it("押した画素の先にある、手前の面を選ぶ", () => {
    const front = venue.surfaces.get("A前")!;
    const at = (x: number, y: number) =>
      project(camera, atSurface(front, { x, y }))!;
    expect(pick(venue, camera, at(0, 0))).toBe("A前");
    expect(pick(venue, camera, at(-0.5, 0.5))).toBe("A前");
    expect(pick(venue, camera, at(-0.8, 0))).not.toBe("A前");
    expect(pick(venue, camera, [-5000, -5000])).toBeNull();
  });

  it("面だけの絵は、枠の全体が面の全体になる", () => {
    const { editor } = setUp();
    editor.selectSurface("A前");
    editor.place();
    const { placements } = editor.mapping;
    const size = { width: 600, height: 600 };
    const view = frontView(venue, placements!, "A前", size)!;
    const face = venue.surfaces.get("A前")!;
    const [x, y, z] = atSurface(face, { x: 0.6, y: -0.6 });
    const row = (i: number) =>
      view.matrix[i]! * x +
      view.matrix[i + 1]! * y +
      view.matrix[i + 2]! * z +
      view.matrix[i + 3]!;
    expect([row(0), row(4), row(8)]).toEqual([
      expect.closeTo(600, 5),
      expect.closeTo(0, 5),
      1,
    ]);
    expect(view).toMatchObject({ alone: face.part, shade: true });
    expect(roamView(venue, placements!, camera).draws).toHaveLength(1);
    expect(frontView(venue, placements!, "無い", size)).toBeNull();
  });
});

describe("表示切替とロック (#1427)", () => {
  const placed = () => {
    const { editor } = setUp();
    editor.selectSurface("A前");
    editor.place();
    return editor;
  };

  it("隠すと位置を残したまま描かず、戻すと同じ所に出る。1 回で戻る", () => {
    const editor = placed();
    const before = editor.placement!;
    editor.markPlacements([0], "hidden", true);
    expect(editor.placement).toEqual({ ...before, hidden: true });
    expect(editor.layout(0).view?.draws).toEqual([]);
    expect(parseCastMapping(editor.mapping)).toEqual(editor.mapping);
    editor.markPlacements([0], "hidden", false);
    expect(editor.placement).toEqual(before);
    editor.undo();
    expect(editor.placement?.hidden).toBe(true);
  });

  it("立体の面をまとめて隠しても、1 回で戻る (#1448)", () => {
    const editor = placed();
    editor.duplicatePlacement();
    editor.duplicatePlacement();
    const marks = () =>
      editor.mapping.placements!.map(({ hidden }) => hidden === true);
    editor.markPlacements([0, 2], "hidden", true);
    expect(marks()).toEqual([true, false, true]);
    editor.undo();
    expect(marks()).toEqual([false, false, false]);
  });

  it("ロックした配置は、動かすのも外すのも、まとめて配るのも効かない", () => {
    const editor = placed();
    editor.markPlacements([0], "locked", true);
    const { mapping } = editor;
    editor.changePlacement({ area, source: { x: 10 } });
    editor.removePlacement();
    const { source } = editor.placement!;
    expect(editor.spread([{ surface: "A前", source, area }])).toBe(false);
    expect(editor.mapping).toBe(mapping);

    editor.spread([
      { surface: "A前", source, area },
      { surface: "A上", source, area },
    ]);
    expect(editor.mapping.placements).toEqual([
      ...mapping.placements!,
      { surface: "A上", source, area },
    ]);
    editor.selectSurface("A前");
    editor.duplicatePlacement();
    expect(editor.placement?.locked).toBeUndefined();
  });
});

describe("選んだものだけを映す (#1457)", () => {
  const drawn = (editor: MappingEditor) => editor.layout(0).view!.draws.length;

  it("面を選び直すと映る面も替わり、やめると元に戻る。設定は変わらない", () => {
    const { editor } = setUp();
    for (const code of ["A前", "A右", "C前"]) {
      editor.selectSurface(code);
      editor.place();
    }
    const { mapping } = editor;
    const part = (code: string) => editor.venue!.surfaces.get(code)!.part;
    const parts = () => editor.layout(0).view!.draws.map((draw) => draw.part);
    expect(drawn(editor)).toBe(3);

    editor.setSolo("surface");
    expect(parts()).toEqual([part("C前")]);
    editor.selectSurface("A右");
    expect(parts()).toEqual([part("A右")]);
    editor.setSolo("solid");
    expect(parts()).toEqual([part("A前"), part("A右")]);
    // 模擬投影も、出力窓と同じ絵を当てる。
    expect(editor.beams()[0]!.layout).toEqual(editor.layout(0));
    editor.selectSurface(null);
    expect(drawn(editor)).toBe(3);

    editor.setSolo(null);
    expect(drawn(editor)).toBe(3);
    expect(editor.mapping).toBe(mapping);
  });
});
