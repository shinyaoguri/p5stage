import { describe, expect, it } from "vitest";

import {
  MAX_CAST_CANVAS_EDGE,
  MAX_CAST_MASK_POINTS,
  MAX_CAST_SURFACES,
  castMappingContract,
  defaultCastMappingConfig,
  parseCastMappingConfig,
  sameCastMappingContract,
  type CastMappingConfig,
} from "../src/cast-mapping";

const twoOutputs = {
  outputs: [
    { width: 1920, height: 1080 },
    { width: 1280, height: 800 },
  ],
};

/** JSON を通した値 (保存して読み戻したもの) を作る。 */
function roundTrip(config: CastMappingConfig): Record<string, unknown> {
  return JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
}

function base(): Record<string, unknown> {
  return roundTrip(defaultCastMappingConfig(twoOutputs));
}

function messageOf(data: unknown, stage = twoOutputs): string {
  const result = parseCastMappingConfig(data, stage);
  return result.ok ? "" : result.message;
}

describe("defaultCastMappingConfig", () => {
  it("出力ごとに 1 面を置き、仮想キャンバスは出力を横に並べた大きさ", () => {
    const config = defaultCastMappingConfig(twoOutputs);
    expect(config.canvas).toEqual({ width: 3200, height: 1080 });
    expect(config.fit).toBe("contain");
    expect(config.masks).toEqual([]);
    expect(config.surfaces.map((s) => [s.output, s.source])).toEqual([
      [0, { x: 0, y: 0, width: 1920, height: 1080 }],
      [1, { x: 1920, y: 0, width: 1280, height: 800 }],
    ]);
    expect(config.surfaces[1]?.quad.bottomRight).toEqual({ x: 1280, y: 800 });
  });

  it("出力が無い・並べると上限を越えるなら投げる", () => {
    expect(() => defaultCastMappingConfig({ outputs: [] })).toThrow(RangeError);
    expect(() =>
      defaultCastMappingConfig({
        outputs: [
          { width: MAX_CAST_CANVAS_EDGE, height: 100 },
          { width: 1, height: 100 },
        ],
      })
    ).toThrow(RangeError);
  });
});

describe("parseCastMappingConfig", () => {
  it("既定の設定を JSON に通しても読める", () => {
    const result = parseCastMappingConfig(base(), twoOutputs);
    expect(result).toEqual({
      ok: true,
      config: defaultCastMappingConfig(twoOutputs),
    });
  });

  it("台形補正で出力の外へ出した隅と、マスクを読める", () => {
    const data = base();
    const surfaces = data.surfaces as Record<string, unknown>[];
    (surfaces[0] as Record<string, unknown>).quad = {
      topLeft: { x: -200, y: 20 },
      topRight: { x: 2000, y: -40 },
      bottomRight: { x: 1900, y: 1100 },
      bottomLeft: { x: 10, y: 1060 },
    };
    data.masks = [
      {
        id: "door",
        output: 1,
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 50, y: 80 },
        ],
      },
    ];
    expect(messageOf(data)).toBe("");
  });

  it("知らない版・新しい版を弾く", () => {
    expect(messageOf({ ...base(), version: 0 })).toBe("version が不正です");
    expect(messageOf({ ...base(), version: 2 })).toMatch("新しい形式です");
    expect(messageOf(null)).toBe("オブジェクトではありません");
  });

  it("仮想キャンバスの大きさと合わせ方を確かめる", () => {
    expect(messageOf({ ...base(), canvas: { width: 0, height: 10 } })).toMatch(
      "仮想キャンバス"
    );
    expect(
      messageOf({
        ...base(),
        canvas: { width: MAX_CAST_CANVAS_EDGE + 1, height: 10 },
      })
    ).toMatch("仮想キャンバス");
    expect(
      messageOf({ ...base(), canvas: { width: 10.5, height: 10 } })
    ).toMatch("仮想キャンバス");
    expect(messageOf({ ...base(), fit: "zoom" })).toBe("合わせ方が不正です");
  });

  it("面の数の上下限を確かめる", () => {
    expect(messageOf({ ...base(), surfaces: [] })).toMatch("面は");
    const surface = (base().surfaces as unknown[])[0] as Record<
      string,
      unknown
    >;
    const many = Array.from({ length: MAX_CAST_SURFACES + 1 }, (_, i) => ({
      ...surface,
      id: `s${i}`,
    }));
    expect(messageOf({ ...base(), surfaces: many })).toMatch("面は");
  });

  it("ステージに無い出力を指す面を弾く (ステージの出力が減ったとき)", () => {
    expect(
      messageOf(base(), { outputs: [{ width: 1920, height: 1080 }] })
    ).toBe("面 2: 出力の番号がステージの出力にありません");
    expect(messageOf(base(), { outputs: [] })).toBe(
      "ステージに出力がありません"
    );
  });

  it("凸でない四隅・遠すぎる隅・有限でない座標を弾く", () => {
    const withQuad = (quad: unknown) => {
      const data = base();
      ((data.surfaces as unknown[])[0] as Record<string, unknown>).quad = quad;
      return messageOf(data);
    };
    const square = {
      topLeft: { x: 0, y: 0 },
      topRight: { x: 100, y: 0 },
      bottomRight: { x: 100, y: 100 },
      bottomLeft: { x: 0, y: 100 },
    };
    expect(withQuad({ ...square, bottomRight: { x: 30, y: 30 } })).toBe(
      "面 1: 四隅が凸の四角形になっていません"
    );
    expect(
      withQuad({ ...square, bottomRight: { x: 1920 * 2 + 1, y: 100 } })
    ).toBe("面 1: 四隅が出力から離れすぎています");
    expect(withQuad({ ...square, topLeft: { x: "0", y: 0 } })).toBe(
      "面 1: 四隅の座標が不正です"
    );
  });

  it("大きさの無い切り出し範囲を弾く (外へはみ出すのは許す)", () => {
    const withSource = (source: unknown) => {
      const data = base();
      ((data.surfaces as unknown[])[0] as Record<string, unknown>).source =
        source;
      return messageOf(data);
    };
    expect(withSource({ x: 0, y: 0, width: 0, height: 10 })).toBe(
      "面 1: 切り出し範囲が不正です"
    );
    expect(withSource({ x: -100, y: 0, width: 5000, height: 10 })).toBe("");
  });

  it("id の形と重なりを確かめる (面とマスクをまたいで)", () => {
    const data = base();
    ((data.surfaces as unknown[])[1] as Record<string, unknown>).id =
      "surface-1";
    expect(messageOf(data)).toBe("面 2: id が不正か、ほかと重なっています");

    const mask = {
      id: "surface-1",
      output: 0,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
    };
    expect(messageOf({ ...base(), masks: [mask] })).toBe(
      "マスク 1: id が不正か、ほかと重なっています"
    );
    expect(
      messageOf({ ...base(), masks: [{ ...mask, id: "has space" }] })
    ).toMatch("id が不正");
  });

  it("マスクの頂点の数を確かめる", () => {
    const mask = (count: number) => ({
      id: "m",
      output: 0,
      points: Array.from({ length: count }, (_, i) => ({ x: i, y: i % 2 })),
    });
    expect(messageOf({ ...base(), masks: [mask(2)] })).toMatch("頂点は");
    expect(
      messageOf({ ...base(), masks: [mask(MAX_CAST_MASK_POINTS + 1)] })
    ).toMatch("頂点は");
    expect(messageOf({ ...base(), masks: [mask(MAX_CAST_MASK_POINTS)] })).toBe(
      ""
    );
  });

  it("読んだ値に、知らない欄を持ち込まない", () => {
    const data = { ...base(), extra: "x" };
    const result = parseCastMappingConfig(data, twoOutputs);
    expect(result.ok && "extra" in result.config).toBe(false);
  });
});

describe("castMappingContract", () => {
  const config = defaultCastMappingConfig(twoOutputs);
  const contract = castMappingContract(config);

  it("四隅・マスク・合わせ方・出力の番号を変えても約束は変わらない", () => {
    const tuned: CastMappingConfig = {
      ...config,
      fit: "cover",
      surfaces: config.surfaces.map((s) => ({
        ...s,
        output: 0,
        quad: { ...s.quad, topLeft: { x: 12, y: 34 } },
      })),
      masks: [
        {
          id: "m",
          output: 0,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 0, y: 1 },
          ],
        },
      ],
    };
    expect(sameCastMappingContract(contract, castMappingContract(tuned))).toBe(
      true
    );
  });

  it("切り出し範囲・面の数・仮想キャンバスの大きさを変えると約束が変わる", () => {
    const [first, second] = config.surfaces;
    if (first === undefined || second === undefined) throw new Error();
    const moved: CastMappingConfig = {
      ...config,
      surfaces: [{ ...first, source: { ...first.source, x: 1 } }, second],
    };
    const fewer: CastMappingConfig = { ...config, surfaces: [first] };
    const wider: CastMappingConfig = {
      ...config,
      canvas: { width: 3840, height: 1080 },
    };
    for (const changed of [moved, fewer, wider]) {
      expect(
        sameCastMappingContract(contract, castMappingContract(changed))
      ).toBe(false);
    }
  });
});
