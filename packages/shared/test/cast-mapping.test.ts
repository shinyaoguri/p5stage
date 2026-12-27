/** マッピングの設定の形と検証 (#1225)。 */

import { describe, expect, it } from "vitest";

import {
  MAX_CAST_CANVAS_EDGE,
  MAX_CAST_FACES,
  MAX_CAST_MASKS,
  MAX_CAST_MASK_POINTS,
  defaultCastMapping,
  parseCastMapping,
  parseOutputLayout,
  type CastFace,
  type CastMapping,
  type CastOutput,
} from "../src/cast-mapping";
import { parseVenueMessage } from "../src/cast-receiver";
import { MAX_CAST_OUTPUTS } from "../src/cast-view";
import { envelope } from "../src/protocol";

const canvas = { width: 1920, height: 1080 };
const mapping = defaultCastMapping(canvas, [
  canvas,
  { width: 1280, height: 800 },
]);
const [output] = mapping.outputs as [CastOutput];
const [face] = output.faces as [CastFace];
const mask = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 50, y: 80 },
];

/** 保存して読み戻した形で読む。 */
const read = (value: unknown): CastMapping | null =>
  parseCastMapping(JSON.parse(JSON.stringify(value)));
const readOutput = (change: object) =>
  read({ ...mapping, outputs: [{ ...output, ...change }] });
const readFace = (change: object) =>
  readOutput({ faces: [{ ...face, ...change }] });
const times = <T>(count: number, item: T): T[] =>
  Array.from({ length: count }, () => item);

describe("新しく作る設定", () => {
  it("どの出力にも、映像の全体を縦横比を保って 1 面で映す", () => {
    expect(mapping.fit).toBe("contain");
    expect(face.quad.bottomRight).toEqual({ x: 1920, y: 1080 });
    const [second] = mapping.outputs[1]!.faces;
    expect(second!.source).toEqual({ x: 0, y: 0, ...canvas });
    expect(second!.quad.topLeft).toEqual({ x: 0, y: 40 });
    expect(second!.quad.bottomRight).toEqual({ x: 1280, y: 760 });
  });

  it("JSON に通しても同じ形で読める", () => {
    expect(read(mapping)).toEqual(mapping);
    const layout = { canvas, fit: "cover", output };
    expect(parseOutputLayout(layout)).toEqual(layout);
  });
});

describe("検証", () => {
  it("知らない版・合わせ方・大きさを読まない", () => {
    for (const change of [
      { version: 1 },
      { version: 4 },
      // 版 3 は、配置を持つ。
      { version: 3 },
      { fit: "zoom" },
      { canvas: { width: 0, height: 10 } },
      { canvas: { width: 10.5, height: 10 } },
      { canvas: { width: MAX_CAST_CANVAS_EDGE + 1, height: 10 } },
    ]) {
      expect(read({ ...mapping, ...change })).toBeNull();
    }
    for (const value of [null, "mapping", [], {}]) {
      expect(parseCastMapping(value)).toBeNull();
      expect(parseOutputLayout(value)).toBeNull();
    }
    expect(readOutput({ size: { width: 1920, height: 0 } })).toBeNull();
  });

  it("個数の上下限", () => {
    const outputs = (count: number) =>
      read({ ...mapping, outputs: times(count, output) });
    expect(outputs(0)).toBeNull();
    expect(outputs(MAX_CAST_OUTPUTS)).not.toBeNull();
    expect(outputs(MAX_CAST_OUTPUTS + 1)).toBeNull();

    const faces = (count: number) => readOutput({ faces: times(count, face) });
    expect(faces(0)).toBeNull();
    expect(faces(MAX_CAST_FACES)).not.toBeNull();
    expect(faces(MAX_CAST_FACES + 1)).toBeNull();

    const masks = (count: number) => readOutput({ masks: times(count, mask) });
    expect(masks(MAX_CAST_MASKS)).not.toBeNull();
    expect(masks(MAX_CAST_MASKS + 1)).toBeNull();

    const points = (count: number) =>
      readOutput({ masks: [times(count, { x: 1, y: 1 })] });
    expect(points(2)).toBeNull();
    expect(points(MAX_CAST_MASK_POINTS)).not.toBeNull();
    expect(points(MAX_CAST_MASK_POINTS + 1)).toBeNull();
  });

  it("切り出し範囲は仮想キャンバスの中で、1 画素以上", () => {
    const source = { x: 960, y: 540, width: 960, height: 540 };
    expect(readFace({ source })).not.toBeNull();
    for (const change of [
      { x: -1 },
      { x: 961 },
      { y: 541 },
      { width: 0.5 },
      { height: 0 },
      { width: null },
    ]) {
      expect(readFace({ source: { ...source, ...change } })).toBeNull();
    }
  });

  it("四隅とマスクは、出力 1 つぶんまで外へ出せる", () => {
    const quad = { ...face.quad, topLeft: { x: -1920, y: -1080 } };
    expect(readFace({ quad })).not.toBeNull();
    expect(
      readFace({ quad: { ...quad, topLeft: { x: -1921, y: 0 } } })
    ).toBeNull();
    const [, ...rest] = mask;
    expect(
      readOutput({ masks: [[{ x: 3840, y: 0 }, ...rest]] })
    ).not.toBeNull();
    expect(readOutput({ masks: [[{ x: 3841, y: 0 }, ...rest]] })).toBeNull();
  });

  it("凸でない・ねじれた・潰れた・有限でない四隅を読まない", () => {
    const { topLeft, topRight, bottomRight, bottomLeft } = face.quad;
    const at = { x: 100, y: 100 };
    for (const quad of [
      { ...face.quad, topLeft: { x: 1900, y: 1070 } },
      { topLeft, topRight, bottomRight: bottomLeft, bottomLeft: bottomRight },
      { topLeft: at, topRight: at, bottomRight: at, bottomLeft: at },
      {
        topLeft: at,
        topRight: { x: 100.5, y: 100 },
        bottomRight: { x: 100.5, y: 100.5 },
        bottomLeft: { x: 100, y: 100.5 },
      },
      { ...face.quad, topLeft: { x: null, y: 0 } },
      { topLeft, topRight, bottomRight },
    ]) {
      expect(readFace({ quad })).toBeNull();
    }
    // JSON では運べないが、`postMessage` では届く。
    expect(
      parseOutputLayout({
        canvas,
        fit: "contain",
        output: {
          ...output,
          faces: [
            { ...face, quad: { ...face.quad, topLeft: { x: NaN, y: 0 } } },
          ],
        },
      })
    ).toBeNull();
  });
});

describe("投影面への配置 (版 3)", () => {
  const placement = {
    surface: "A前",
    source: { x: 0, y: 0, ...canvas },
    area: {
      topLeft: { x: -1, y: -0.5 },
      topRight: { x: 1, y: -0.5 },
      bottomRight: { x: 1, y: 0.5 },
      bottomLeft: { x: -1, y: 0.5 },
    },
  };
  const placed = { ...mapping, version: 3, placements: [placement] };
  const readPlacement = (change: object) =>
    read({ ...placed, placements: [{ ...placement, ...change }] });

  it("配置と補正を読み戻せる。配置を持つ設定は、いつも版 3", () => {
    const correction = face.quad;
    const full = {
      ...placed,
      outputs: mapping.outputs.map((one) => ({ ...one, correction })),
    };
    // 補正は出力の大きさで検証するので、小さい出力では広げた位置として読める。
    expect(read(full)).toEqual(full);
    expect(read({ ...placed, placements: [] })!.placements).toEqual([]);
    expect(read({ ...mapping, placements: [] })!.version).toBe(3);
  });

  it("版 2 の設定は、配置を足さずに版 2 のまま読む", () => {
    const old = read(mapping)!;
    expect(old.version).toBe(2);
    expect("placements" in old).toBe(false);
  });

  it("読めない配置は断る", () => {
    for (const change of [
      { surface: "" },
      { surface: 1 },
      { surface: "x".repeat(200) },
      { source: { x: 0, y: 0, width: 0, height: 1 } },
      { area: null },
      { area: { ...placement.area, topLeft: { x: 0, y: null } } },
      { area: { ...placement.area, topLeft: { x: 20_000, y: 0 } } },
      { area: { ...placement.area, topLeft: placement.area.bottomRight } },
      {
        area: {
          topLeft: { x: 0, y: 0 },
          topRight: { x: 1e-4, y: 0 },
          bottomRight: { x: 1e-4, y: 1e-4 },
          bottomLeft: { x: 0, y: 1e-4 },
        },
      },
    ])
      expect(readPlacement(change)).toBeNull();
    const many = Array.from({ length: 129 }, () => placement);
    expect(read({ ...placed, placements: many })).toBeNull();
    expect(readOutput({ correction: {} })).toBeNull();
  });

  it("模型と見え方は、数が合わないものを読まない", () => {
    const part = { start: 0, count: 3, oneSided: false };
    const points = new Float32Array(9);
    const venue = (mesh: object) =>
      parseVenueMessage(envelope({ type: "venue", mesh }));
    expect(venue({ points, parts: [part] })).toEqual({ points, parts: [part] });
    for (const mesh of [
      { points: [...points], parts: [part] },
      { points: new Float32Array(8), parts: [] },
      { points: new Float32Array(9).fill(NaN), parts: [] },
      { points, parts: [{ ...part, count: 4 }] },
      { points, parts: [{ ...part, start: -1 }] },
      { points, parts: [{ ...part, oneSided: undefined }] },
    ])
      expect(venue(mesh)).toBeNull();

    const matrix = Array(12).fill(0) as number[];
    const view = {
      matrix,
      depth: [0, 0, 0, 1],
      alone: null,
      draws: [{ part: 0, place: matrix, source: placement.source }],
    };
    const layout = { canvas, fit: "contain", output };
    expect(parseOutputLayout({ ...layout, view })).toEqual({ ...layout, view });
    for (const change of [
      { matrix: matrix.slice(1) },
      { depth: [0, 0, 0, NaN] },
      { alone: -1 },
      { draws: [{ part: 0.5, place: matrix, source: placement.source }] },
      { draws: [{ part: 0, place: matrix, source: {} }] },
    ])
      expect(
        parseOutputLayout({ ...layout, view: { ...view, ...change } })
      ).toBeNull();
  });

  it("模擬投影で当てる絵は、レンズか画面のどちらかを持ち、入れ子にしない (#1404)", () => {
    const matrix = Array<number>(12).fill(0);
    const view = { matrix, depth: [0, 0, 0, 1], alone: null, draws: [] };
    const layout = { canvas, fit: "contain", output };
    const beam = {
      layout: { ...layout, view },
      throw: { matrix, depth: [0, 0, 0, 1], from: [0, 1, 2], part: null },
    };
    const read = (beams: unknown) =>
      parseOutputLayout({ ...layout, view, beams });
    const screen = { ...beam.throw, from: null, part: 3 };
    const good = [beam, { layout, throw: screen }];
    expect(read(good)).toEqual({ ...layout, view, beams: good });
    for (const bad of [
      { ...beam, throw: { ...beam.throw, part: 3 } },
      { ...beam, throw: { ...screen, part: null } },
      { ...beam, throw: { ...beam.throw, from: [0, NaN, 2] } },
      { ...beam, layout: { ...beam.layout, beams: [] } },
      { throw: beam.throw },
    ])
      expect(read([bad])).toBeNull();
    expect(read(Array(MAX_CAST_OUTPUTS + 1).fill(beam))).toBeNull();
  });

  it("重なりの分け方と、映さない面を読み戻せる。無い設定には足さない (#1410)", () => {
    const outputs = mapping.outputs.map((one) => ({ ...one, off: ["A前"] }));
    const full = { ...placed, outputs, blend: { width: 0.4 } };
    expect(read(full)).toEqual(full);
    expect(read(placed)).toEqual(placed);
    // 手で四隅を置く設定には、分け方が無い。
    expect(read({ ...mapping, blend: { width: 1 } })).toEqual(mapping);
    for (const blend of [null, {}, { width: -0.1 }, { width: 1.1 }])
      expect(read({ ...placed, blend })).toBeNull();
    for (const off of [null, [""], [1], Array(513).fill("A前")])
      expect(readOutput({ off })).toBeNull();
  });

  it("重なりの受け持ちの材料は、機器の数がそろったものだけを読む (#1410)", () => {
    const matrix = Array<number>(12).fill(0);
    const lens = { matrix, depth: [0, 0, 0, 1], from: [0, 1, 2], part: null };
    const share = { self: 1, width: 0.5, throws: [lens, lens], off: [[3], []] };
    const read = (change: object) =>
      parseOutputLayout({
        canvas,
        fit: "contain",
        output,
        view: {
          matrix,
          depth: [0, 0, 0, 1],
          alone: null,
          draws: [],
          share: { ...share, ...change },
        },
      });
    expect(read({})!.view!.share).toEqual(share);
    for (const bad of [
      { self: 2 },
      { width: NaN },
      { off: [[]] },
      { off: [[-1], []] },
      { throws: [lens, { ...lens, from: null }] },
    ])
      expect(read(bad)).toBeNull();
  });
});
