/** 投影面への配置から、出力の絵を計算する (#1393)。期待値は、作った三角形と三角比から出す。 */

import {
  CAST_PLACED_VERSION,
  defaultCastMapping,
  envelope,
  parseCastMapping,
  parseOutputLayout,
  parseVenueMessage,
  rectQuad,
  type CastMapping,
  type CastPlacement,
  type Matrix34,
  type OutputView,
} from "@p5stage/shared";
import { Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { buildVenue } from "../src/components/stages/venue-mesh";
import type { Surface } from "../src/components/stages/mesh";
import { project } from "../src/lib/stages/calibrate";
import type { SolidDef, StageScene, Vec3 } from "../src/lib/stages/model";
import {
  opticsOf,
  outputView,
  placedWhole,
  type Venue,
} from "../src/lib/stages/venue-view";
import { MappingEditor } from "../src/scripts/cast/mapping";
import { exhibition } from "../../../e2e/stage-example";

/** 受け側が検証して読む形。 */
const received = (view: OutputView) => {
  const { canvas, fit, outputs } = defaultCastMapping(HD, [HD]);
  return parseOutputLayout(
    JSON.parse(JSON.stringify({ canvas, fit, output: outputs[0], view }))
  )?.view;
};
const HD = { width: 1920, height: 1080 };
const WHOLE = { x: 0, y: 0, ...HD };

const wall = (over: Partial<SolidDef> = {}): SolidDef => ({
  code: "W",
  name: "壁",
  kind: "plane",
  params: { w: 4, h: 2 },
  pos: [0, 1, 0],
  ...over,
});
const scene = (solids: SolidDef[], over: Partial<StageScene> = {}) => ({
  seat: [0, 0, 5] as Vec3,
  solids,
  projectors: [
    {
      pos: [2, 1.5, 4] as Vec3,
      target: [0, 1, 0] as Vec3,
      ...HD,
      throwRatio: 1.2,
      mount: "投影",
    },
  ],
  ...over,
});
const put = (
  venue: Venue,
  placements: CastPlacement[],
  change: Partial<CastMapping["outputs"][number]> = {}
): CastMapping => {
  const base = defaultCastMapping(
    HD,
    venue.outputs.map(() => HD)
  );
  return {
    ...base,
    version: CAST_PLACED_VERSION,
    outputs: base.outputs.map((output) => ({ ...output, ...change })),
    placements,
  };
};
const at = (m: Matrix34, [x, y, z]: Vec3) => {
  const row = (i: number) =>
    m[i]! * x + m[i + 1]! * y + m[i + 2]! * z + m[i + 3]!;
  return [row(0) / row(8), row(4) / row(8)] as const;
};
const close = (
  [x, y]: readonly [number, number],
  [a, b]: readonly [number, number]
) => {
  expect(x).toBeCloseTo(a, 5);
  expect(y).toBeCloseTo(b, 5);
};

describe("投影面", () => {
  it("平らな面は、表から見た右と下を軸にする", () => {
    const { surfaces, mesh } = buildVenue(scene([wall()]), new Map());
    const face = surfaces.get("W")!;
    expect([face.width, face.height]).toEqual([4, 2]);
    close([face.right[0], face.down[1]], [1, -1]);
    expect(face.center).toEqual([0, 1, 0]);
    expect(parseVenueMessage(envelope({ type: "venue", mesh }))).toEqual(mesh);
  });

  it("どの面も右・下・表の向きがそろい、立体を動かすと軸も動く", () => {
    const { surfaces, mesh } = buildVenue(exhibition, new Map());
    for (const { part, right, down, center } of surfaces.values()) {
      const { start } = mesh.parts[part]!;
      const [a, b, c] = [0, 1, 2].map((i) =>
        new Vector3().fromArray(mesh.points, (start + i) * 3)
      ) as [Vector3, Vector3, Vector3];
      const normal = b.sub(a).cross(c.sub(a)).normalize();
      const front = new Vector3(...down).cross(new Vector3(...right));
      expect(front.dot(normal)).toBeCloseTo(1, 4);
      expect(new Vector3(...center).sub(a).dot(normal)).toBeCloseTo(0, 4);
    }
    const [turned] = [
      buildVenue(scene([wall({ rot: [0, 90, 0] })]), new Map()),
    ];
    close(
      [turned.surfaces.get("W")!.right[0], turned.surfaces.get("W")!.right[2]],
      [0, -1]
    );
  });

  it("GLB は倍率を掛け、面の番号を識別子に付け、表だけが光を遮る", () => {
    const surface = {
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ].map((p) => new Vector3(...(p as Vec3))),
      uv: [],
      indices: [0],
    } as unknown as Surface;
    const { surfaces, mesh } = buildVenue(
      scene([
        wall({ kind: "glb", hash: "h", params: { scale: 2 }, pos: [0, 0, 0] }),
      ]),
      new Map([["h", [surface]]])
    );
    expect(surfaces.get("W1")!.width).toBe(2);
    expect(mesh.parts).toEqual([{ start: 0, count: 3, oneSided: true }]);
  });
});

describe("プロジェクタの見え方", () => {
  const venue = buildVenue(scene([wall()]), new Map());
  const placed = placedWhole("W", { width: 4, height: 2 }, WHOLE);

  it("面の点を、合わせ込みと同じ画素へ写す", () => {
    const view = outputView(venue, put(venue, [placed]), 0)!;
    expect(received(view)).toEqual(view);
    const optics = opticsOf(exhibition.projectors[0]!);
    expect(optics.rot[2]).toBe(0);
    const target = venue.outputs[0]!;
    if (target.kind !== "projector") throw new Error();
    for (const p of [
      [-2, 0, 0],
      [2, 2, 0],
      [0.3, 1.2, 0],
    ] as Vec3[])
      close(at(view.matrix, p), project(target.optics, p)!);
    // 狙った点は、画面の中央に映る。
    close(at(view.matrix, [0, 1, 0]), [960, 540]);
    expect(view.depth.slice(0, 3)).toEqual(view.matrix.slice(8, 11));
  });

  it("作品は縦横比を保って面の中央に置き、面の点から作品の点が引ける", () => {
    const [draw] = outputView(venue, put(venue, [placed]), 0)!.draws;
    // 高さ 2 m に収まるので、幅は 2 × 16 / 9 m。
    const half = 16 / 9;
    close(at(draw!.place, [0, 1, 0]), [960, 540]);
    close(at(draw!.place, [-half, 2, 0]), [0, 0]);
    close(at(draw!.place, [half, 0, 0]), [1920, 1080]);
  });

  it("切り出した範囲を、凸な四隅の行き先へ写す", () => {
    const source = { x: 480, y: 270, width: 960, height: 540 };
    const area = {
      ...rectQuad({ x: -1, y: -0.5, width: 2, height: 1 }),
      topRight: { x: 0.6, y: -0.3 },
    };
    const [draw] = outputView(
      venue,
      put(venue, [{ surface: "W", source, area }]),
      0
    )!.draws;
    close(at(draw!.place, [-1, 1.5, 0]), [480, 270]);
    close(at(draw!.place, [0.6, 1.3, 0]), [1440, 270]);
    close(at(draw!.place, [1, 0.5, 0]), [1440, 810]);
    // 四隅の中では、同次座標の重みが正。受け側は負の側を描かない。
    const w = draw!.place.slice(8);
    expect(w[0]! * 0 + w[1]! * 1 + w[3]!).toBeGreaterThan(0);
  });

  it("補正は、計算した絵の全体を四隅へ動かす", () => {
    const correction = rectQuad({ x: 100, y: 50, width: 960, height: 540 });
    const plain = outputView(venue, put(venue, [placed]), 0)!;
    const fixed = outputView(venue, put(venue, [placed], { correction }), 0)!;
    const [x, y] = at(plain.matrix, [1, 1.5, 0]);
    close(at(fixed.matrix, [1, 1.5, 0]), [100 + x / 2, 50 + y / 2]);
    // 奥行きは補正で変わらない。
    expect(fixed.depth).toEqual(plain.depth);
  });

  it("プロジェクタを動かすと絵だけが変わり、配置は変わらない", () => {
    const before = put(venue, [placed]);
    const moved = buildVenue(
      scene([wall()], {
        projectors: [
          { ...scene([]).projectors[0]!, pos: [-3, 1, 4], throwRatio: 1.5 },
        ],
      }),
      new Map()
    );
    const editor = new MappingEditor(HD, [HD], () => undefined);
    editor.open(before);
    editor.setVenue(venue);
    const first = editor.layout(0).view!;
    editor.setVenue(moved);
    const second = editor.layout(0).view!;
    expect(second.matrix).not.toEqual(first.matrix);
    expect(second.draws).toEqual(first.draws);
    expect(editor.mapping.placements).toEqual(before.placements);
  });

  it("模型に無い面への配置は残し、映さない", () => {
    const lost = { ...placed, surface: "無い" };
    const mapping = put(venue, [lost, placed]);
    expect(parseCastMapping(mapping)!.placements).toHaveLength(2);
    expect(outputView(venue, mapping, 0)!.draws).toHaveLength(1);
  });
});

describe("ディスプレイの見え方", () => {
  const screen = wall({
    code: "S",
    pixels: [1920, 1080],
    params: { w: 1.6, h: 0.9 },
    pos: [0, 1, 1],
    rot: [0, 30, 0],
  });
  const venue = buildVenue(scene([wall(), screen]), new Map());
  const placements = ["W", "S"].map((code) =>
    placedWhole(code, venue.surfaces.get(code)!, WHOLE)
  );
  const mapping = put(venue, placements);

  it("画面いっぱいに置いた作品は、画素がそのまま並ぶ", () => {
    const view = outputView(venue, mapping, 1)!;
    const { part, center, right, down } = venue.surfaces.get("S")!;
    expect(view.alone).toBe(part);
    expect(view.draws.map((draw) => draw.part)).toEqual([part]);
    const p = center.map(
      (n, i) => n + right[i]! * 0.4 + down[i]! * -0.3
    ) as Vec3;
    close(at(view.matrix, p), [1440, 180]);
    close(at(view.draws[0]!.place, p), [1440, 180]);
  });

  it("ディスプレイの画面へは、プロジェクタから映さない", () => {
    const view = outputView(venue, mapping, 0)!;
    expect(view.alone).toBeNull();
    expect(view.draws.map((draw) => draw.part)).toEqual([
      venue.surfaces.get("W")!.part,
    ]);
  });
});

describe("重なりの受け持ち (#1410)", () => {
  const lens = scene([]).projectors[0]!;
  const venue = buildVenue(
    scene(
      [
        wall(),
        wall({
          code: "S",
          pixels: [1920, 1080],
          params: { w: 1.6, h: 0.9 },
          pos: [0, 1, 1],
        }),
      ],
      { projectors: [lens, { ...lens, pos: [-2, 1.5, 4] }] }
    ),
    new Map()
  );
  const wallPart = venue.surfaces.get("W")!.part;
  const placements = [placedWhole("W", venue.surfaces.get("W")!, WHOLE)];
  const shared = (change: Partial<CastMapping> = {}) => ({
    ...put(venue, placements),
    blend: { width: 0.5 },
    ...change,
  });

  it("プロジェクタには自分の番号と全部の機器を渡し、ディスプレイと分け方の無い設定には渡さない", () => {
    const view = outputView(venue, shared(), 1)!;
    expect(view.share).toMatchObject({ self: 1, width: 0.5 });
    expect(view.share!.throws.map(({ from }) => from)).toEqual([
      lens.pos,
      [-2, 1.5, 4],
      null,
    ]);
    // 機器の行列は、出力の全体を 0〜1 とする。狙った点は中央。
    close(at(view.share!.throws[0]!.matrix, [0, 1, 0]), [0.5, 0.5]);
    expect(received(view)).toEqual(view);
    expect(outputView(venue, shared(), 2)!.share).toBeUndefined();
    expect(outputView(venue, put(venue, placements), 0)!.share).toBeUndefined();
  });

  it("映さない面は、その機器の絵から消え、ほかの機器に伝わる", () => {
    const base = shared();
    const mapping = shared({
      outputs: base.outputs.map((output, index) =>
        index === 0 ? { ...output, off: ["W", "無い"] } : output
      ),
    });
    expect(outputView(venue, mapping, 0)!.draws).toEqual([]);
    const other = outputView(venue, mapping, 1)!;
    expect(other.draws).toHaveLength(1);
    expect(other.share!.off).toEqual([[wallPart], [], []]);
  });

  it("投影面に配り始めるとぼかし、前の設定は開いてもそのまま重ねる", () => {
    const editor = new MappingEditor(HD, [HD, HD], () => undefined);
    editor.useSurfaces(true);
    expect(editor.mapping.blend).toEqual({ width: 1 });
    editor.selectSurface("W");
    editor.toggleOutput(1);
    expect(editor.mapping.outputs.map(({ off }) => off)).toEqual([
      undefined,
      ["W"],
    ]);
    // プロジェクタの解像度が変わっても、映さない面は変わらない。
    editor.setOutputs([HD, { width: 1280, height: 720 }]);
    expect(editor.mapping.outputs[1]!.off).toEqual(["W"]);
    editor.toggleOutput(1);
    editor.open(put(venue, placements));
    expect(editor.mapping.blend).toBeUndefined();
    editor.useSurfaces(false);
    expect(editor.mapping.version).toBe(2);
  });
});

describe("平らな面に重ねて並べたプロジェクタ (#1493)", () => {
  const picture = (code: string, x: number, over: Partial<SolidDef> = {}) =>
    wall({
      code,
      kind: "display",
      pixels: [1920, 1080],
      params: { w: 4, h: 2.25 },
      pos: [x, 1.2, 0],
      ...over,
    });
  const build = (...solids: SolidDef[]) =>
    buildVenue(scene(solids, { projectors: [] }), new Map());

  it("つながった 1 枚の面になり、どの点にも、2 台が作品の同じ所を映す", () => {
    const venue = build(picture("PS1", -1), picture("PS2", 1));
    expect([...venue.surfaces.keys()]).toEqual(["PS1"]);
    const face = venue.surfaces.get("PS1")!;
    expect([face.width, face.height, ...face.center]).toEqual([
      6, 2.25, 0, 1.2, 0,
    ]);
    const mapping = {
      ...put(venue, [placedWhole("PS1", face, WHOLE)]),
      blend: { width: 1 },
    };
    const views = [0, 1].map((i) => outputView(venue, mapping, i)!);
    // 壁の中央は、左の台では右寄り、右の台では左寄りに映り、作品ではどちらも中央。
    close(at(views[0]!.matrix, [0, 1.2, 0]), [1440, 540]);
    close(at(views[1]!.matrix, [0, 1.2, 0]), [480, 540]);
    for (const view of views)
      close(at(view.draws[0]!.place, [0, 1.2, 0]), [960, 540]);
    expect(views.map((view) => view.share!.self)).toEqual([0, 1]);
    expect(views[0]!.share!.throws).toHaveLength(2);
    expect(views[0]!.share!.throws.every(({ from }) => from![2]! > 0)).toBe(
      true
    );
    expect(received(views[1]!)).toEqual(views[1]);
  });

  it("重なっていない台・ディスプレイ・別の平面の台は、1 台ずつの面のまま", () => {
    const kinds = (...solids: SolidDef[]) =>
      build(...solids).outputs.map(({ kind }) => kind);
    expect(kinds(picture("PS1", -2), picture("PS2", 2))).toEqual([
      "display",
      "display",
    ]);
    expect(kinds(picture("DP1", -1), picture("DP2", 1))).toEqual([
      "display",
      "display",
    ]);
    expect(
      kinds(picture("PS1", -1), picture("PS2", 1, { pos: [1, 1.2, 0.5] }))
    ).toEqual(["display", "display"]);
  });

  it("壁に当てる別のプロジェクタとは、面も光も分けない", () => {
    const venue = buildVenue(
      scene([picture("PS1", -1), picture("PS2", 1), wall({ pos: [0, 1, 2] })]),
      new Map()
    );
    const both = ["PS1", "W"].map((code) =>
      placedWhole(code, venue.surfaces.get(code)!, WHOLE)
    );
    const mapping = { ...put(venue, both), blend: { width: 1 } };
    const parts = [0, 1, 2].map((i) =>
      outputView(venue, mapping, i)!.draws.map(({ part }) => part)
    );
    const [flat, other] = ["PS1", "W"].map(
      (code) => venue.surfaces.get(code)!.part
    );
    expect(parts).toEqual([[other], [flat], [flat]]);
    expect(outputView(venue, mapping, 1)!.share!.throws).toHaveLength(2);
    expect(outputView(venue, mapping, 0)!.share).toBeUndefined();
  });

  it("縦に回した 3 台も、順につながっていれば 1 枚になる", () => {
    const turned = { rot: [0, 90, 0] as Vec3 };
    const venue = build(
      picture("PS1", 0, { ...turned, pos: [0, 1.2, 3] }),
      picture("PS2", 0, { ...turned, pos: [0, 1.2, -3] }),
      picture("PS3", 0, { ...turned, pos: [0, 1.2, 0] })
    );
    expect(venue.surfaces.size).toBe(1);
    const face = venue.surfaces.get("PS1")!;
    expect(face.width).toBeCloseTo(10, 6);
    face.center.forEach((n, i) => expect(n).toBeCloseTo(i === 1 ? 1.2 : 0, 6));
  });
});

describe("編集中の設定", () => {
  it("配置が無ければ、手で置いた面のまま渡す", () => {
    const editor = new MappingEditor(HD, [HD], () => undefined);
    expect(editor.layout(0).view).toBeUndefined();
  });

  it("模型を読み込むまでは、合わせる前の絵を渡さない", () => {
    const venue = buildVenue(scene([wall()]), new Map());
    const editor = new MappingEditor(HD, [HD], () => undefined);
    editor.open(put(venue, [placedWhole("W", { width: 4, height: 2 }, WHOLE)]));
    const { view } = editor.layout(0);
    expect(view!.draws).toEqual([]);
    expect(received(view!)).toEqual(view);
  });
});
