/** マッピングの設定の形と検証 (#1225)。 */

import { describe, expect, it } from "vitest";

import {
  MAX_CAST_CANVAS_EDGE,
  MAX_CAST_FACES,
  MAX_CAST_MASKS,
  MAX_CAST_MASK_POINTS,
  MAX_CAST_OUTPUTS,
  defaultCastMapping,
  parseCastMapping,
  parseOutputLayout,
  type CastFace,
  type CastMapping,
  type CastOutput,
} from "../src/cast-mapping";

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
