import {
  PLAIN_CAST_COLOR,
  defaultCastOutput,
  envelope,
  parseLayoutMessage,
  rectQuad,
  type CastPattern,
  type OutputLayout,
  type Quad,
} from "@p5stage/shared";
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
import { FrameMeter } from "../../client/src/receiver/frame-meter";
import {
  mappedPicture,
  renderFrame,
  wholePicture,
} from "../../client/src/receiver/frame";
import { LayoutInbox } from "../../client/src/receiver/layout-inbox";
import { tintOf } from "../../client/src/receiver/program";
import { drawPattern } from "../../client/src/receiver/test-pattern";

/** 偽の文書の要素。canvas は大きさ、iframe は中の文書を持つ。 */
interface FakeCanvas {
  width: number;
  height: number;
  visible?: boolean;
  connected?: boolean;
}
interface FakeDoc {
  iframes?: { doc: FakeDoc | null; shown?: boolean }[];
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
  shown: (frame) => (frame as { shown?: boolean }).shown ?? true,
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

  it("見せる前の実行の canvas は選ばない (#1422)", () => {
    const shown = { width: 100, height: 100 };
    const next = { width: 100, height: 100 };
    const tree = opener({
      iframes: [
        { doc: { canvases: [next] }, shown: false },
        { doc: { canvases: [shown] } },
      ],
    });
    expect(findSourceCanvas(tree, access)).toBe(shown);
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
  it.each([1, 16])(
    "面とマスクが %i 個ずつでも取り込みは 1 描画に 1 回",
    (count) => {
      const { gl, count: calls } = fakeGl();
      const compositor = new Compositor(gl);
      const [whole] = wholePicture(size, { width: 1920, height: 1080 }).faces;
      const faces = Array.from({ length: count }, (): Face => whole!);
      const mask = [
        { x: 0, y: 0 },
        { x: 9, y: 0 },
        { x: 0, y: 9 },
      ];
      const masks = Array.from({ length: count }, () => mask);
      const current = vi.fn(() => ({ canvas, size }));

      expect(
        renderFrame({ current }, compositor, () => ({ faces, masks }))
      ).toBe("showing");
      expect(current).toHaveBeenCalledTimes(1);
      expect(calls("texImage2D")).toBe(1);
      // 面は 1 回、マスクは重なりを数えるのと塗るのとで 2 回。
      expect(calls("drawArrays")).toBe(count * 3);
    }
  );

  it("canvas が無い・読めないときは黒だけを描く", () => {
    const draw = vi.fn();
    const whole = () => wholePicture(size, size);
    const nothing = { faces: [], masks: [] };
    expect(
      renderFrame({ current: () => null }, { capture: vi.fn(), draw }, whole)
    ).toBe("waiting");
    const capture = () => {
      throw new DOMException("", "SecurityError");
    };
    expect(
      renderFrame(
        { current: () => ({ canvas, size }) },
        { capture, draw },
        whole
      )
    ).toBe("blocked");
    expect(draw.mock.calls).toEqual([[nothing], [nothing]]);
  });

  it("全体を、縦横比を保って出力の中央に置く", () => {
    const [face] = wholePicture(
      { width: 100, height: 100 },
      { width: 1920, height: 1080 }
    ).faces;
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

const HD = { width: 1920, height: 1080 };
const layoutOf = (change: Partial<OutputLayout> = {}): OutputLayout => ({
  canvas: HD,
  fit: "contain",
  output: defaultCastOutput(HD, HD),
  ...change,
});

describe("合わせた並び", () => {
  const square = { width: 500, height: 500 };

  it.each([
    // 正方形の作品は、高さ 1080 に収めて左右が余る。
    ["contain", { x: -7 / 18, y: 0, width: 16 / 9, height: 1 }],
    // 幅 1920 に広げて上下が切れる。
    ["cover", { x: 0, y: 7 / 32, width: 1, height: 9 / 16 }],
    ["stretch", { x: 0, y: 0, width: 1, height: 1 }],
  ] as const)("大きさの違う作品を %s で合わせる", (fit, expected) => {
    const [face] = mappedPicture(layoutOf({ fit }), square, HD).faces;
    for (const edge of ["x", "y", "width", "height"] as const) {
      expect(face!.source[edge]).toBeCloseTo(expected[edge], 6);
    }
  });

  it("切り出しは映像の割合に、四隅とマスクは窓の画素に直す", () => {
    const output = {
      size: { width: 1280, height: 800 },
      faces: [
        {
          source: { x: 960, y: 0, width: 960, height: 540 },
          quad: rectQuad({ x: 0, y: 0, width: 640, height: 400 }),
        },
      ],
      masks: [
        [
          { x: 0, y: 0 },
          { x: 1280, y: 0 },
          { x: 1280, y: 800 },
        ],
      ],
    };
    // 半分の大きさで、横に 100 画素ずつ余る窓。
    const { faces, masks } = mappedPicture(layoutOf({ output }), HD, {
      width: 840,
      height: 400,
    });
    expect(faces).toEqual([
      {
        source: { x: 0.5, y: 0, width: 0.5, height: 0.5 },
        quad: rectQuad({ x: 100, y: 0, width: 320, height: 200 }),
      },
    ]);
    expect(masks).toEqual([
      [
        { x: 100, y: 0 },
        { x: 740, y: 0 },
        { x: 740, y: 400 },
      ],
    ]);
  });
});

describe("模擬投影 (#1404)", () => {
  const square = { width: 500, height: 500 };
  const matrix = Array.from({ length: 12 }, (_, i) => i + 1);
  const mesh = { points: new Float32Array(9), parts: [] };
  const thrown = { matrix, depth: [0, 0, 0, 1], from: [0, 0, 1], part: null };
  const view = {
    matrix,
    depth: [0, 0, 0, 1],
    alone: null,
    draws: [
      {
        part: 0,
        place: matrix,
        source: { x: 0, y: 0, width: 960, height: 540 },
      },
    ],
  };

  it("当てる絵は、同じ並びを受け取った出力窓の絵と同じになる", () => {
    const mask = [
      { x: 0, y: 0 },
      { x: 960, y: 0 },
      { x: 960, y: 540 },
    ];
    const plain = layoutOf();
    const layout = {
      ...plain,
      output: { ...plain.output, masks: [mask] },
      view,
    };
    const roam = layoutOf({
      view: { ...view, draws: [], shade: true },
      beams: [{ layout, throw: thrown }],
    });
    const window = { width: 300, height: 500 };
    const [beam] = mappedPicture(roam, square, window, mesh).beams!;
    expect(beam!.size).toEqual(HD);
    expect(beam!.picture).toEqual(mappedPicture(layout, square, HD, mesh));
    expect(beam!.picture.masks).toEqual([mask]);
    expect(beam!.throw).toBe(thrown);
  });

  it("4K の出力は縮めて描く", () => {
    const size = { width: 3840, height: 2160 };
    const plain = layoutOf();
    const layout = { ...plain, output: { ...plain.output, size } };
    const roam = layoutOf({ view, beams: [{ layout, throw: thrown }] });
    const [beam] = mappedPicture(roam, HD, HD, mesh).beams!;
    expect(beam!.size).toEqual(HD);
  });
});

describe("並びの受け口", () => {
  const cast = "https://cast.example";
  const sender = {} as Window;
  const layout = layoutOf();
  const event = {
    isTrusted: true,
    origin: cast,
    source: sender,
    data: envelope({ type: "layout", layout }),
  };

  it("cast の操作画面から届いた並びを読む", () => {
    const inbox = new LayoutInbox(cast, sender);
    expect(inbox.latest).toBeNull();
    inbox.receive(event);
    expect(inbox.latest).toEqual(layout);
  });

  it("作ったイベント・別のオリジン・別の窓からの知らせを読まない", () => {
    const inbox = new LayoutInbox(cast, sender);
    inbox.receive({ ...event, isTrusted: false });
    inbox.receive({ ...event, origin: "https://c-key.example" });
    inbox.receive({ ...event, source: {} as Window });
    inbox.receive({ ...event, source: null });
    expect(inbox.latest).toBeNull();
  });

  it("映せない並びは捨て、直前の並びを保つ", () => {
    const inbox = new LayoutInbox(cast, sender);
    inbox.receive(event);
    const [face] = layout.output.faces;
    const broken = {
      ...layout,
      output: {
        ...layout.output,
        faces: [
          { ...face, quad: { ...face!.quad, topLeft: { x: 1900, y: 1070 } } },
        ],
      },
    };
    inbox.receive({
      ...event,
      data: envelope({ type: "layout", layout: broken }),
    });
    expect(inbox.latest).toEqual(layout);
  });
});

describe("描画の回数 (#1334)", () => {
  it("1 秒ごとに fps を返し、数え直す", () => {
    const meter = new FrameMeter();
    const run = (from: number, step: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        meter.tick(from + index * step)
      ).filter((fps) => fps !== null);
    expect(run(5000, 20, 51)).toEqual([50]);
    expect(run(6100, 100, 10)).toEqual([10]);
  });

  it("作品が重くて 1 秒を越えても、越えた分で割る", () => {
    const meter = new FrameMeter();
    meter.tick(0);
    expect(meter.tick(2000)).toBe(1);
  });
});

describe("テストパターン (#1453)", () => {
  it("知らない柄は映さず、知っている柄と枠線だけを読む", () => {
    const read = (change: object) =>
      parseLayoutMessage(
        envelope({ type: "layout", layout: { ...layoutOf(), ...change } })
      );
    expect(read({ pattern: "grid", marks: true })).toMatchObject({
      pattern: "grid",
      marks: true,
    });
    const unknown = read({ pattern: "spiral", marks: "yes" });
    expect(unknown).toEqual(layoutOf());
  });

  it("枠線は、模擬投影で当てる絵にも付く", () => {
    const layout = layoutOf({ marks: true });
    expect(mappedPicture(layout, HD, HD).marks).toBe(true);
    expect(mappedPicture(layoutOf(), HD, HD).marks).toBeUndefined();
  });

  it("出力の明るさと色は、1 倍なら何も変えない (#1454)", () => {
    expect(mappedPicture(layoutOf(), HD, HD).tint).toBeUndefined();
    const { output } = layoutOf();
    const colored = layoutOf({
      output: {
        ...output,
        color: { ...PLAIN_CAST_COLOR, brightness: 0.5, red: 2 },
      },
    });
    expect(mappedPicture(colored, HD, HD).tint).toEqual({
      gain: [1, 0.5, 0.5],
      lift: 0,
    });
    // コントラストは、中間の灰色を動かさない。
    const { gain, lift } = tintOf({ ...PLAIN_CAST_COLOR, contrast: 0.4 });
    expect(0.5 * gain[0] + lift).toBeCloseTo(0.5);
  });

  it("ぼかす幅は、出力の画素から窓の画素に直す (#1458)", () => {
    const { output } = layoutOf();
    const [face] = output.faces;
    const corner = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    const layout = layoutOf({
      output: {
        ...output,
        faces: [{ ...face!, fade: { top: 100, right: 0, bottom: 0, left: 0 } }],
        masks: [corner, corner],
        maskMarks: [{}, { blur: 40 }],
      },
    });
    const half = { width: HD.width / 2, height: HD.height / 2 };
    const picture = mappedPicture(layout, HD, half);
    expect(picture.blurs).toEqual([0, 20]);
    const fade = picture.faces[0]!.fade!;
    // 上の辺から 25 px で半分。ほかの辺は、どこでも 1。
    expect(fade[1]! * 25 + fade[3]!).toBeCloseTo(0.5);
    expect(fade.slice(4)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(mappedPicture(layoutOf(), HD, HD)).not.toHaveProperty("blurs");
  });

  it("柄は絵の端まで描き、動く柄は時刻だけで位置が決まる", () => {
    const drawn = (pattern: CastPattern, at = 0) => {
      const rects: number[][] = [];
      const ink = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        fillRect: (...rect: number[]) => rects.push(rect),
        beginPath: () => undefined,
        arc: () => undefined,
        stroke: () => undefined,
      };
      drawPattern(ink, pattern, HD, at);
      return rects;
    };
    expect(drawn("white")).toEqual([[0, 0, 1920, 1080]]);
    for (const pattern of ["grid", "bars", "motion"] as const) {
      const [, ...rects] = drawn(pattern, 2000);
      expect(
        Math.max(...rects.map(([x, , w]) => x! + w!))
      ).toBeGreaterThanOrEqual(1920);
      expect(
        Math.max(...rects.map(([, y, , h]) => y! + h!))
      ).toBeGreaterThanOrEqual(1080);
    }
    expect(drawn("motion", 500)).toEqual(drawn("motion", 4500));
    expect(drawn("motion", 500)).not.toEqual(drawn("motion", 900));
  });
});
