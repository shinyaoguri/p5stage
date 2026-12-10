/**
 * 出現の動きの時刻表 (#416、ADR 0064 追記「動き」の表)。
 *
 * 見るのは、表の区間がそのまま組まれていること (十字・線・地・中身)、全体の長さ
 * (880ms・1 項目ごとに +80ms)、長さの単位と緩急が tokens.css の値と一致していること。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  appearDuration,
  appearSchedule,
  DUR_CROSS,
  DUR_FADE,
  DUR_LINE,
  DUR_STAGGER,
  DIALOG_RATE,
  MENU_DURATION,
  EASE_OUT,
  type AppearStep,
} from "../src/lib/ui/appear-schedule";

/** 部品ごとの区間 `[始まり, 終わり]` を引く。 */
function span(steps: readonly AppearStep[], key: string): [number, number] {
  const step = steps.find((candidate) => keyOf(candidate) === key);
  if (step === undefined) throw new Error(`${key} がありません`);
  return [step.delay, step.delay + step.duration];
}

function keyOf(step: AppearStep): string {
  const part = step.part;
  switch (part.kind) {
    case "cross":
      return `cross:${part.corner}`;
    case "line":
      return `line:${part.side}`;
    case "ground":
      return "ground";
    case "item":
      return `item:${part.index}`;
  }
}

describe("appearSchedule", () => {
  const steps = appearSchedule(1);

  it("十字は左上から時計回りに 80ms ずつずらして打ち、480ms で出揃う", () => {
    expect(span(steps, "cross:top-left")).toEqual([0, 240]);
    expect(span(steps, "cross:top-right")).toEqual([80, 320]);
    expect(span(steps, "cross:bottom-right")).toEqual([160, 400]);
    expect(span(steps, "cross:bottom-left")).toEqual([240, 480]);
  });

  it("上と左の線は 0〜480ms、右と下の線は 240〜640ms で伸びる", () => {
    expect(span(steps, "line:top")).toEqual([0, 480]);
    expect(span(steps, "line:left")).toEqual([0, 480]);
    expect(span(steps, "line:right")).toEqual([240, 640]);
    expect(span(steps, "line:bottom")).toEqual([240, 640]);
  });

  it("地は 320〜640ms、中身は 560ms から 320ms", () => {
    expect(span(steps, "ground")).toEqual([320, 640]);
    expect(span(steps, "item:0")).toEqual([560, 880]);
  });

  it("形の変化 (十字・線) は ease-out、不透明度だけの変化 (地・中身) は等速", () => {
    for (const step of steps) {
      const kind = step.part.kind;
      expect(step.easing, keyOf(step)).toBe(
        kind === "cross" || kind === "line" ? EASE_OUT : "linear"
      );
    }
  });

  it("中身が 1 項目のとき全体は 880ms で、1 項目増えるごとに 80ms 延びる", () => {
    expect(appearDuration(appearSchedule(1))).toBe(880);
    expect(appearDuration(appearSchedule(2))).toBe(960);
    expect(appearDuration(appearSchedule(8))).toBe(1440);
  });

  it("中身の項目は 80ms ずつずれ、どれも 320ms で出る", () => {
    const many = appearSchedule(4);
    expect(span(many, "item:1")).toEqual([640, 960]);
    expect(span(many, "item:3")).toEqual([800, 1120]);
  });

  it("中身が無くても枠と地は同じ時刻で出る (640ms で終わる)", () => {
    const empty = appearSchedule(0);
    expect(empty.some((step) => step.part.kind === "item")).toBe(false);
    expect(appearDuration(empty)).toBe(640);
  });
});

describe("ダイアログの倍率 (#471)", () => {
  const steps = appearSchedule(1, { rate: DIALOG_RATE });

  it("ダイアログは半分の長さ: 中身が 1 項目で 440ms、1 項目増えるごとに 40ms 延びる", () => {
    expect(appearDuration(steps)).toBe(440);
    expect(appearDuration(appearSchedule(3, { rate: DIALOG_RATE }))).toBe(520);
  });

  it("並びは変えず、どの時刻も半分にする", () => {
    expect(span(steps, "cross:bottom-left")).toEqual([120, 240]);
    expect(span(steps, "line:right")).toEqual([120, 320]);
    expect(span(steps, "ground")).toEqual([160, 320]);
    expect(span(steps, "item:0")).toEqual([280, 440]);
  });

  it("緩急は等倍と同じ", () => {
    expect(steps.map((step) => step.easing)).toEqual(
      appearSchedule(1).map((step) => step.easing)
    );
  });
});

describe("メニューの長さ (#499)", () => {
  it("項目数にかかわらず全体は MENU_DURATION (200ms) で出揃う", () => {
    expect(MENU_DURATION).toBe(200);
    for (const count of [0, 1, 3, 8, 20]) {
      const steps = appearSchedule(count, { duration: MENU_DURATION });
      expect(appearDuration(steps)).toBeCloseTo(200, 6);
    }
  });

  it("並びは変えず、表の全体を縮めて 200ms に収める", () => {
    // 1 項目の等倍は 880ms なので、どの時刻も 200/880 倍になる。
    const steps = appearSchedule(1, { duration: 200 });
    const k = 200 / 880;
    expect(span(steps, "item:0")[0]).toBeCloseTo(560 * k, 6);
    expect(span(steps, "line:right")[1]).toBeCloseTo(640 * k, 6);
  });

  it("緩急は等倍と同じ", () => {
    expect(
      appearSchedule(3, { duration: 200 }).map((step) => step.easing)
    ).toEqual(appearSchedule(3).map((step) => step.easing));
  });
});

describe("tokens.css との一致", () => {
  const tokensCss = readFileSync(
    new URL("../src/styles/tokens.css", import.meta.url),
    "utf8"
  );

  function token(name: string): string {
    const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(tokensCss);
    if (match?.[1] === undefined) throw new Error(`--${name} がありません`);
    return match[1].trim();
  }

  it("長さの単位は --dur-cross / --dur-line / --dur-fade / --dur-stagger と同じ", () => {
    expect(token("dur-cross")).toBe(`${DUR_CROSS}ms`);
    expect(token("dur-line")).toBe(`${DUR_LINE}ms`);
    expect(token("dur-fade")).toBe(`${DUR_FADE}ms`);
    expect(token("dur-stagger")).toBe(`${DUR_STAGGER}ms`);
  });

  it("緩急は --ease-out と同じ", () => {
    expect(token("ease-out")).toBe(EASE_OUT);
  });
});
