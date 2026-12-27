import { projected } from "../src/lib/stages/model";
import { describe, expect, it } from "vitest";
import {
  arrangeable,
  inchesOf,
  lapMax,
  nextPanel,
  panelsOf,
  placesOf,
  sized,
  solidsOf,
  type Panel,
  without,
} from "../src/lib/stages/display-row";
import { parseStage } from "../src/lib/stages/model";

const row = (count: number) => {
  const panels: Panel[] = [];
  for (let i = 0; i < count; i++) panels.push(nextPanel(panels));
  return panels;
};
const scene = (panels: Panel[]) => ({
  solids: solidsOf(panels),
  rooms: [],
  projectors: [],
  seat: [0, 0, 3] as [number, number, number],
});

describe("ディスプレイの大きさと間隔から空間を作る (#1449)", () => {
  it("型と縦横比から実寸が決まる", () => {
    const { width, height } = sized(55, [3840, 2160]);
    expect(width).toBeCloseTo(1.2176, 4);
    expect(height).toBeCloseTo(0.6849, 4);
    const [panel] = row(1);
    expect(inchesOf(panel!)).toBeCloseTo(55, 6);
  });

  it("床からの高さと隣との間隔のとおりに並び、全体の中央が 0 になる", () => {
    const panels = row(2);
    Object.assign(panels[1]!, { gap: 0.3, base: 1.1 });
    const [a, b] = solidsOf(panels);
    expect(b!.pos[0] - a!.pos[0]).toBeCloseTo(panels[0]!.width + 0.3, 9);
    expect(a!.pos[0] + b!.pos[0]).toBeCloseTo(0, 9);
    expect(a!.pos[1] - a!.params.h! / 2).toBeCloseTo(0.8, 9);
    expect(b!.pos[1] - b!.params.h! / 2).toBeCloseTo(1.1, 9);
  });

  it("2 段 2 列のように、上や左にも並べられる", () => {
    const panels = row(4);
    Object.assign(panels[2]!, { side: "above", to: 1, gap: 0.02 });
    Object.assign(panels[3]!, { side: "above", to: 0, gap: 0.02 });
    const [a, b, c, d] = placesOf(panels);
    expect(c!.x).toBe(b!.x);
    expect(d!.x).toBe(a!.x);
    expect(c!.y).toBeCloseTo(0.8 + panels[1]!.height + 0.02, 9);
    expect(d!.y).toBe(c!.y);
  });

  it("保存して読み戻しても、同じ間隔・相手・置き場所になる", () => {
    const panels = row(5);
    Object.assign(panels[1]!, { gap: 0.3 });
    Object.assign(panels[2]!, { side: "left", to: 0, gap: 0.12, base: 0.95 });
    Object.assign(panels[3]!, { side: "above", to: 1, gap: 0.02 });
    Object.assign(panels[4]!, { side: "below", to: 0, gap: 0.04 });
    const saved = parseStage({
      name: "並び",
      visibility: "unlisted",
      scene: JSON.parse(JSON.stringify(scene(panels))),
    }).scene;
    expect(arrangeable(saved)).toBe(true);
    const back = panelsOf(saved);
    expect(back.map(({ side, to }) => [side, to]).slice(1)).toEqual([
      ["right", 0],
      ["left", 0],
      ["above", 1],
      ["below", 0],
    ]);
    [0.3, 0.12, 0.02, 0.04].forEach((gap, i) =>
      expect(back[i + 1]!.gap).toBeCloseTo(gap, 5)
    );
    solidsOf(back).forEach((s, i) =>
      s.pos.forEach((n, k) =>
        expect(n).toBeCloseTo(saved.solids[i]!.pos[k]!, 5)
      )
    );
  });

  it("向きや奥行きを変えたもの・ほかの物があるものは、この並べ方では開かない", () => {
    const { solids } = scene(row(2));
    const [a, b] = solids;
    expect(arrangeable({ ...scene(row(2)), solids: [] })).toBe(false);
    for (const change of [
      { rot: [0, 30, 0] },
      { pos: [0, 1, 0.5] },
      { kind: "plane" },
    ] as Partial<typeof a>[])
      expect(
        arrangeable({ ...scene(row(2)), solids: [a!, { ...b!, ...change }] })
      ).toBe(false);
  });
});

describe("平らな面に映すプロジェクタの画面 (#1477)", () => {
  it("重なりの幅は、保存して読み戻しても残る。ディスプレイは重ねられない (#1493)", () => {
    const panels: Panel[] = [];
    for (const light of [true, true, true, true, false])
      panels.push(nextPanel(panels, light));
    for (const p of panels) Object.assign(p, { width: 3, height: 1.6 });
    Object.assign(panels[1]!, { gap: -0.4 });
    Object.assign(panels[2]!, { gap: -0.9 });
    Object.assign(panels[3]!, { to: 0, side: "above", gap: -0.2 });
    expect(panels.map((_, i) => lapMax(panels, i))).toEqual([0, 3, 3, 1.6, 0]);
    const solids = solidsOf(panels);
    expect(solids[1]!.pos[0] - solids[0]!.pos[0]).toBeCloseTo(2.6, 9);
    const back = panelsOf({ solids });
    expect(back.slice(1, 4).map(({ to, side }) => [to, side])).toEqual([
      [0, "right"],
      [1, "right"],
      [0, "above"],
    ]);
    [-0.4, -0.9, -0.2].forEach((gap, i) =>
      expect(back[i + 1]!.gap).toBeCloseTo(gap, 5)
    );
  });

  it("大きさは同じ種類から引き継ぎ、ディスプレイと同じ立体で残り、読み戻しても見分けられる", () => {
    const panels = [nextPanel([])];
    panels.push(nextPanel(panels, true));
    Object.assign(panels[1]!, { width: 3, height: 1.6875, gap: 0.5, base: 1 });
    panels.push(nextPanel(panels), nextPanel(panels, true));
    expect(panels.map((p) => p.code)).toEqual(["DP1", "PS1", "DP2", "PS2"]);
    expect(inchesOf(panels[2]!)).toBeCloseTo(55, 6);
    expect(panels[3]!.width).toBe(3);

    const { scene: read } = parseStage({
      name: "常設の壁",
      visibility: "unlisted",
      scene: scene(panels),
    });
    const back = panelsOf(read);
    expect(back.map(projected)).toEqual([false, true, false, true]);
    expect(back[1]).toMatchObject({ width: 3, base: 1 });
    expect(back[1]!.gap).toBeCloseTo(0.5, 6);
  });

  it("途中の 1 台を外しても、残りの置き場所の関係は変わらない", () => {
    const panels = row(4);
    Object.assign(panels[1]!, { gap: 0.4 });
    Object.assign(panels[2]!, { to: 1, side: "above", gap: 0.2 });
    Object.assign(panels[3]!, { to: 1, gap: 0.3 });
    const before = solidsOf(panels);
    const after = solidsOf(without(panels, 1));
    expect(after.map((s) => s.code)).toEqual(["DP1", "DP3", "DP4"]);
    for (const [a, b] of [
      [0, 1],
      [1, 2],
    ] as const) {
      const old = [before[0]!, before[2]!, before[3]!];
      for (const axis of [0, 1] as const)
        expect(after[b]!.pos[axis] - after[a]!.pos[axis]).toBeCloseTo(
          old[b]!.pos[axis] - old[a]!.pos[axis],
          6
        );
    }
  });
});
