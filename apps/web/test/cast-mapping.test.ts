/** マッピングの編集 (#1225)。どう触っても、持っている設定は映せる形のままであること。 */

import {
  MAX_CAST_FACES,
  MAX_CAST_MASK_POINTS,
  PLAIN_CAST_COLOR,
  isConvexQuad,
  parseCastMapping,
} from "@p5stage/shared";
import { describe, expect, it, vi } from "vitest";

import { MappingEditor } from "../src/scripts/cast/mapping";

const HD = { width: 1920, height: 1080 };
const setUp = (sizes = [HD]) => {
  const onChange = vi.fn();
  return { editor: new MappingEditor(HD, sizes, onChange), onChange };
};

describe("四隅", () => {
  it("選んだ隅だけを動かし、変わったことを知らせる", () => {
    const { editor, onChange } = setUp();
    editor.selectPoint(1);
    editor.movePoint({ x: 1500, y: 200 });
    editor.nudge({ x: -1, y: 0 });
    expect(editor.face!.quad).toEqual({
      topLeft: { x: 0, y: 0 },
      topRight: { x: 1499, y: 200 },
      bottomRight: { x: 1920, y: 1080 },
      bottomLeft: { x: 0, y: 1080 },
    });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it.each([
    { x: 1900, y: 1070 },
    { x: 5000, y: 5000 },
    { x: -9999, y: 0 },
    { x: NaN, y: 0 },
  ])("%o へ引いても、凸で範囲の中に留まる", (to) => {
    const { editor } = setUp();
    editor.movePoint(to);
    expect(isConvexQuad(editor.face!.quad)).toBe(true);
    expect(parseCastMapping(editor.mapping)).not.toBeNull();
  });

  it("1 点に寄せても潰れきらない", () => {
    const { editor } = setUp();
    for (let round = 0; round < 60; round += 1) {
      editor.selectPoint(round % 4);
      editor.movePoint({ x: 960, y: 540 });
    }
    expect(parseCastMapping(editor.mapping)).not.toBeNull();
  });

  it("四隅を戻しても、切り出しは残す", () => {
    const { editor } = setUp();
    editor.setSource({ width: 960 });
    editor.movePoint({ x: 300, y: 300 });
    editor.resetQuad();
    expect(editor.face!.quad.topLeft).toEqual({ x: 0, y: 0 });
    expect(editor.face!.source.width).toBe(960);
  });
});

describe("切り出し", () => {
  it("仮想キャンバスからはみ出す分は縮める", () => {
    const { editor } = setUp();
    editor.setSource({ x: 960 });
    expect(editor.face!.source).toEqual({
      x: 960,
      y: 0,
      width: 960,
      height: 1080,
    });
    editor.setSource({ y: 9999, height: -5 });
    expect(editor.face!.source).toEqual({
      x: 960,
      y: 1079,
      width: 960,
      height: 1,
    });
  });
});

describe("面とマスク", () => {
  it("足したものを選び、消したら最初の面に戻る。最後の 1 面は消せない", () => {
    const { editor } = setUp();
    editor.addFace();
    expect(editor.selection).toMatchObject({ kind: "face", index: 1 });
    editor.addMask();
    expect(editor.selection).toMatchObject({ kind: "mask", index: 0 });
    editor.removeItem();
    expect(editor.selection).toMatchObject({ kind: "face", index: 0 });
    editor.removeItem();
    editor.removeItem();
    expect(editor.output.faces).toHaveLength(1);
    expect(editor.output.masks).toHaveLength(0);
  });

  it("上限を越えて足さず、選んでいるものも変えない", () => {
    const { editor } = setUp();
    for (let i = 0; i < MAX_CAST_FACES + 3; i += 1) editor.addFace();
    expect(editor.output.faces).toHaveLength(MAX_CAST_FACES);
    expect(editor.selection.index).toBe(MAX_CAST_FACES - 1);

    editor.addMask();
    for (let i = 0; i < MAX_CAST_MASK_POINTS + 3; i += 1) editor.addPoint();
    expect(editor.mask).toHaveLength(MAX_CAST_MASK_POINTS);
  });

  it("頂点を足し引きし、3 つより減らさない。凹んだ形にもできる", () => {
    const { editor } = setUp();
    editor.addMask();
    editor.addPoint();
    expect(editor.mask).toHaveLength(5);
    expect(editor.mask![1]).toEqual({ x: 960, y: 405 });
    editor.movePoint({ x: 960, y: 600 });
    expect(editor.mask![1]).toEqual({ x: 960, y: 600 });
    for (let i = 0; i < 5; i += 1) editor.removePoint();
    expect(editor.mask).toHaveLength(3);
  });
});

describe("出力", () => {
  it("出力ごとに別々に持ち、ステージを開くと並びと大きさを合わせる", () => {
    const { editor } = setUp();
    editor.movePoint({ x: 100, y: 100 });
    editor.setOutputs([HD, { width: 1280, height: 800 }]);
    expect(editor.mapping.outputs).toHaveLength(2);
    // 大きさの同じ出力は、先に合わせた形を残す。
    expect(editor.face!.quad.topLeft).toEqual({ x: 100, y: 100 });

    editor.selectOutput(1);
    editor.addMask();
    expect(editor.layout(0).output.masks).toHaveLength(0);
    expect(editor.layout(1).output.masks).toHaveLength(1);

    editor.setOutputs([{ width: 800, height: 600 }]);
    expect(editor.selection.output).toBe(0);
    expect(editor.face!.quad.topLeft).toEqual({ x: 0, y: 75 });
  });

  it("保存した設定を開くと、大きさの変わった出力だけ合わせる前の形になる", () => {
    const small = { width: 1280, height: 800 };
    const before = setUp([HD, small, small]).editor;
    before.movePoint({ x: 100, y: 100 });
    before.selectOutput(1);
    before.movePoint({ x: 50, y: 60 });
    before.setFit("cover");

    const same = setUp([HD, small, small]).editor;
    expect(same.open(before.mapping)).toBe(0);
    expect(same.mapping).toEqual(before.mapping);

    // 2 台目の解像度が変わり、3 台目が無くなった。
    const { editor } = setUp([HD, HD]);
    expect(editor.open(before.mapping)).toBe(1);
    expect(editor.mapping.outputs[0]).toEqual(before.mapping.outputs[0]);
    expect(editor.mapping.outputs[1]).toEqual(setUp([HD]).editor.output);
    expect(editor.mapping.fit).toBe("cover");
  });

  it("機器を足し引きして並びが変わっても、同じ機器の形を選び直す", () => {
    const of = (code: string) => ({ ...HD, code });
    const saved = setUp().editor;
    saved.setOutputs([of("PJ1"), of("DP1")]);
    saved.selectOutput(1);
    saved.movePoint({ x: 100, y: 100 });

    // 間にプロジェクタを足した。
    const { editor } = setUp();
    editor.setOutputs([of("PJ1"), of("PJ2"), of("DP1")]);
    expect(editor.open(saved.mapping)).toBe(1);
    const corner = (i: number) =>
      editor.mapping.outputs[i]!.faces[0]!.quad.topLeft;
    expect(corner(1)).toEqual({ x: 0, y: 0 });
    expect(corner(2)).toEqual({ x: 100, y: 100 });

    // 消して置き直した別の機器には引き継がない。
    editor.setOutputs([of("PJ1"), of("DP2")]);
    expect(corner(1)).toEqual({ x: 0, y: 0 });
  });

  it("識別子を持たない前の形は、並び順で対応させる", () => {
    const saved = setUp([HD, HD]).editor;
    saved.selectOutput(1);
    saved.movePoint({ x: 100, y: 100 });
    const { editor } = setUp();
    editor.setOutputs([
      { ...HD, code: "PJ1" },
      { ...HD, code: "PJ2" },
    ]);
    expect(editor.open(saved.mapping)).toBe(0);
    expect(editor.mapping.outputs[1]).toMatchObject({
      code: "PJ2",
      faces: [{ quad: { topLeft: { x: 100, y: 100 } } }],
    });
  });

  it("合わせ方は全体で 1 つ", () => {
    const { editor } = setUp([HD, HD]);
    editor.setFit("cover");
    expect(editor.layout(0).fit).toBe("cover");
    expect(editor.layout(1).fit).toBe("cover");
  });
});

describe("作品だけの大きさの合わせ方 (#1439)", () => {
  it("映し方だけを替え、保存する設定と、元に戻す履歴には入れない", () => {
    const { editor, onChange } = setUp();
    const before = editor.mapping;
    editor.overrideFit("cover");
    expect(editor.layout(0).fit).toBe("cover");
    expect(editor.mapping).toBe(before);
    expect(editor.canUndo).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    editor.setFit("stretch");
    expect(editor.fit).toBe("cover");
    editor.overrideFit(null);
    expect(editor.layout(0).fit).toBe("stretch");
  });
});

describe("マスクを隠す・ロックする (#1456)", () => {
  it("隠したマスクは出力へ送らず、戻すと同じ形で効く。1 回で戻せる", () => {
    const { editor } = setUp();
    editor.addMask();
    editor.addMask();
    editor.movePoint({ x: 10, y: 20 });
    const [first, second] = editor.output.masks;
    editor.markMask(0, "hidden", true);
    expect(editor.layout(0).output).not.toHaveProperty("maskMarks");
    expect(editor.layout(0).output.masks).toEqual([second]);
    expect(editor.output.masks).toEqual([first, second]);
    editor.undo();
    expect(editor.layout(0).output.masks).toEqual([first, second]);
    editor.redo();
    editor.markMask(0, "hidden", false);
    expect(editor.layout(0).output.masks).toEqual([first, second]);
    // 設定が無くなれば、前の版と同じ形に戻る。
    expect(editor.output).not.toHaveProperty("maskMarks");
  });

  it("ロックしたマスクは、どの操作でも変わらない", () => {
    const { editor } = setUp();
    editor.addMask();
    editor.markMask(0, "locked", true);
    const { mapping } = editor;
    editor.movePoint({ x: 0, y: 0 });
    editor.nudge({ x: 5, y: 5 });
    editor.addPoint();
    editor.removePoint();
    editor.removeItem();
    expect(editor.mapping).toBe(mapping);
    // 面とほかのマスクは動かせる。
    editor.addMask();
    editor.movePoint({ x: 0, y: 0 });
    expect(editor.mask![0]).toEqual({ x: 0, y: 0 });
  });

  it("消したマスクの設定だけが無くなり、保存した形を読み直しても残る", () => {
    const { editor } = setUp();
    for (let i = 0; i < 3; i += 1) editor.addMask();
    editor.markMask(2, "locked", true);
    editor.selectItem("mask", 0);
    editor.removeItem();
    expect(editor.output.maskMarks).toEqual([{}, { locked: true }]);
    const saved: unknown = JSON.parse(JSON.stringify(editor.mapping));
    expect(parseCastMapping(saved)).toEqual(editor.mapping);
    const output = { ...editor.output, maskMarks: [{ locked: true }] };
    expect(
      parseCastMapping({ ...editor.mapping, outputs: [output] })
    ).toBeNull();
  });
});

describe("ふちのぼかし (#1458)", () => {
  it("面とマスクに幅を持ち、0 に戻すと前の版と同じ形に戻る", () => {
    const { editor } = setUp();
    editor.addMask();
    editor.addMask();
    const { mapping } = editor;
    editor.setMaskBlur(40);
    editor.markMask(1, "locked", true);
    editor.setMaskBlur(80);
    // 受け側には、ぼかす幅だけを、映すマスクの並びで渡す。
    expect(editor.layout(0).output.maskMarks).toEqual([{}, { blur: 40 }]);
    editor.markMask(0, "hidden", true);
    expect(editor.layout(0).output.maskMarks).toEqual([{ blur: 40 }]);
    editor.markMask(0, "hidden", false);
    editor.markMask(1, "locked", false);
    editor.setMaskBlur(0);
    editor.selectItem("face", 0);
    editor.setFade({ top: 30 });
    expect(editor.face!.fade).toEqual({
      top: 30,
      right: 0,
      bottom: 0,
      left: 0,
    });
    const saved: unknown = JSON.parse(JSON.stringify(editor.mapping));
    expect(parseCastMapping(saved)).toEqual(editor.mapping);
    // 負の幅は受け付けない。
    editor.setFade({ top: -1 });
    expect(editor.face!.fade!.top).toBe(30);
    editor.setFade({ top: 0 });
    expect(editor.mapping).toEqual(mapping);
  });
});

describe("出力ごとの明るさと色 (#1454)", () => {
  it("選んだ出力だけが変わり、元の色に戻すと前の版と同じ形に戻る", () => {
    const { editor } = setUp();
    const { mapping } = editor;
    editor.startGesture();
    editor.setColor({ brightness: 0.9 });
    editor.setColor({ brightness: 0.85 });
    editor.endGesture();
    editor.setColor({ red: 1.1 });
    expect(editor.layout(0).output.color).toEqual({
      brightness: 0.85,
      contrast: 1,
      red: 1.1,
      green: 1,
      blue: 1,
    });
    const saved: unknown = JSON.parse(JSON.stringify(editor.mapping));
    expect(parseCastMapping(saved)).toEqual(editor.mapping);
    editor.undo();
    expect(editor.color).toMatchObject({ brightness: 0.85, red: 1 });
    // 引いている間の変更は、1 回で戻る。
    editor.undo();
    expect(editor.mapping).toEqual(mapping);
    editor.redo();
    editor.setColor(PLAIN_CAST_COLOR);
    expect(editor.mapping).toEqual(mapping);
  });

  it("範囲の外の値と、欠けた値は読まない", () => {
    const { editor } = setUp();
    for (const color of [
      null,
      {},
      { ...PLAIN_CAST_COLOR, red: -0.1 },
      { ...PLAIN_CAST_COLOR, contrast: 2.1 },
      { ...PLAIN_CAST_COLOR, blue: "1" },
    ])
      expect(
        parseCastMapping({
          ...editor.mapping,
          outputs: [{ ...editor.output, color }],
        })
      ).toBeNull();
  });
});
