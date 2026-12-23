import type { Quad } from "@p5stage/shared";
import { describe, expect, it, vi } from "vitest";

import {
  CanvasSource,
  findSourceCanvas,
  RESELECT_FRAMES,
  type NativeAccess,
  type WindowTree,
} from "../../client/src/receiver/canvas-source";
import {
  Compositor,
  placement,
  type Face,
} from "../../client/src/receiver/compositor";
import { renderFrame, wholeOutput } from "../../client/src/receiver/frame";

/** 偽の文書の要素。canvas は大きさ、iframe は中の文書を持つ。 */
interface FakeCanvas {
  width: number;
  height: number;
  visible?: boolean;
  connected?: boolean;
}
interface FakeDoc {
  iframes?: { doc: FakeDoc | null }[];
  canvases?: FakeCanvas[];
}

/** 別オリジンの窓。文書を読むと投げる。 */
const FOREIGN = Symbol("別オリジン");

const access: NativeAccess = {
  documentOf(view) {
    if (view === FOREIGN) throw new DOMException("", "SecurityError");
    return view;
  },
  select: (doc, selector) =>
    (selector === "iframe"
      ? (doc as FakeDoc).iframes
      : (doc as FakeDoc).canvases) ?? [],
  frameDocument: (frame) => (frame as { doc: FakeDoc | null }).doc,
  size: (canvas) => canvas as FakeCanvas,
  visible: (canvas) => (canvas as FakeCanvas).visible ?? true,
  connected: (canvas) => (canvas as FakeCanvas).connected ?? true,
};

const opener = (...views: unknown[]): WindowTree =>
  views as unknown as WindowTree;
const runner = (...canvases: FakeCanvas[]): FakeDoc => ({
  iframes: [{ doc: { canvases } }, { doc: null }, { doc: {} }],
});

describe("映す canvas の選び方", () => {
  it("同じオリジンの窓だけを辿り、いちばん大きい見える canvas を選ぶ", () => {
    const main = { width: 640, height: 360 };
    const tree = opener(
      FOREIGN,
      runner({ width: 10, height: 10 }, main, {
        width: 4000,
        height: 4000,
        visible: false,
      })
    );
    expect(findSourceCanvas(tree, access)).toBe(main);
  });

  it("canvas が無ければ null", () => {
    expect(findSourceCanvas(opener(FOREIGN, runner()), access)).toBeNull();
    expect(findSourceCanvas(opener(), access)).toBeNull();
  });

  it("外れた canvas はすぐに、増えた canvas は一定の間隔で選び直す", () => {
    const first: FakeCanvas = { width: 100, height: 100 };
    const canvases = [first];
    const source = new CanvasSource(opener(runner(...canvases)), access);
    expect(source.current()?.canvas).toBe(first);

    const doc = runner(first);
    const watched = new CanvasSource(opener(doc), access);
    expect(watched.current()?.canvas).toBe(first);
    const second: FakeCanvas = { width: 200, height: 200 };
    doc.iframes![0]!.doc!.canvases!.push(second);
    for (let i = 1; i < RESELECT_FRAMES; i += 1) {
      expect(watched.current()?.canvas).toBe(first);
    }
    expect(watched.current()?.canvas).toBe(second);

    second.connected = false;
    doc.iframes![0]!.doc!.canvases!.pop();
    expect(watched.current()?.canvas).toBe(first);
  });
});

/** 呼ばれた回数だけを数える WebGL の代わり。 */
function fakeGl() {
  const calls = new Map<string, number>();
  const gl = new Proxy(
    { drawingBufferWidth: 1920, drawingBufferHeight: 1080 } as Record<
      string,
      unknown
    >,
    {
      get(target, name: string) {
        if (name in target) return target[name];
        if (/^[A-Z0-9_]+$/.test(name)) return 1;
        return () => {
          calls.set(name, (calls.get(name) ?? 0) + 1);
          return {};
        };
      },
    }
  );
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    count: (name: string) => calls.get(name) ?? 0,
  };
}

const canvas = {} as HTMLCanvasElement;
const size = { width: 640, height: 360 };

describe("取り込みと合成", () => {
  it.each([1, 16])("面が %i 枚でも取り込みは 1 描画に 1 回", (count) => {
    const { gl, count: calls } = fakeGl();
    const compositor = new Compositor(gl);
    const [whole] = wholeOutput(size, { width: 1920, height: 1080 });
    const faces = Array.from({ length: count }, (): Face => whole!);
    const current = vi.fn(() => ({ canvas, size }));

    expect(renderFrame({ current }, compositor, () => faces)).toBe("showing");
    expect(current).toHaveBeenCalledTimes(1);
    expect(calls("texImage2D")).toBe(1);
    expect(calls("drawArrays")).toBe(count);
  });

  it("canvas が無い・読めないときは黒だけを描く", () => {
    const draw = vi.fn();
    const faces = () => wholeOutput(size, size);
    expect(
      renderFrame({ current: () => null }, { capture: vi.fn(), draw }, faces)
    ).toBe("waiting");
    const capture = () => {
      throw new DOMException("", "SecurityError");
    };
    expect(
      renderFrame(
        { current: () => ({ canvas, size }) },
        { capture, draw },
        faces
      )
    ).toBe("blocked");
    expect(draw.mock.calls).toEqual([[[]], [[]]]);
  });

  it("全体を、縦横比を保って出力の中央に置く", () => {
    const [face] = wholeOutput(
      { width: 100, height: 100 },
      { width: 1920, height: 1080 }
    );
    expect(face!.quad.topLeft).toEqual({ x: 420, y: 0 });
    expect(face!.quad.bottomRight).toEqual({ x: 1500, y: 1080 });
  });

  it("四隅を出力の画素の位置に写す。凸でない四隅は描かない", () => {
    const output = { width: 200, height: 100 };
    const quad: Quad = {
      topLeft: { x: 20, y: 10 },
      topRight: { x: 180, y: 0 },
      bottomRight: { x: 150, y: 100 },
      bottomLeft: { x: 0, y: 80 },
    };
    const m = placement(quad, output)!;
    const project = (u: number, v: number) => {
      const row = (i: number) => m[i]! * u + m[i + 3]! * v + m[i + 6]!;
      return {
        x: ((row(0) / row(2) + 1) / 2) * output.width,
        y: ((1 - row(1) / row(2)) / 2) * output.height,
      };
    };
    for (const [u, v, corner] of [
      [0, 0, quad.topLeft],
      [1, 0, quad.topRight],
      [1, 1, quad.bottomRight],
      [0, 1, quad.bottomLeft],
    ] as const) {
      expect(project(u, v).x).toBeCloseTo(corner.x, 3);
      expect(project(u, v).y).toBeCloseTo(corner.y, 3);
    }
    expect(
      placement({ ...quad, topRight: quad.bottomLeft }, output)
    ).toBeNull();
  });
});
