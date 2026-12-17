/**
 * 見本帳の試行「メニューの枠と開閉」の案 B / C の時刻表 (#987)。
 *
 * 見るのは、右上 (開閉ボタンの側) から描き始めること、「線 → 面 → 文字」の順、
 * 右上から伸ばす線の向き、全体の長さが項目数によらず決めた長さになること。
 */

import { describe, expect, it } from "vitest";

import { appearDuration } from "../src/lib/ui/appear-schedule";
import {
  ORIGIN_OPEN_B,
  ORIGIN_OPEN_C,
  originSchedule,
  type OriginStep,
} from "../src/components/design-trials/menu-motion-schedule";

function keyOf(step: OriginStep): string {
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

function find(steps: readonly OriginStep[], key: string): OriginStep {
  const step = steps.find((candidate) => keyOf(candidate) === key);
  if (step === undefined) throw new Error(`${key} がありません`);
  return step;
}

const end = (step: OriginStep): number => step.delay + step.duration;

describe("originSchedule (#987 の案 B / C)", () => {
  it("全体の長さは決めた長さで、項目数によらない", () => {
    for (const count of [0, 1, 3, 12]) {
      expect(appearDuration(originSchedule(count, ORIGIN_OPEN_B))).toBeCloseTo(
        ORIGIN_OPEN_B
      );
      expect(appearDuration(originSchedule(count, ORIGIN_OPEN_C))).toBeCloseTo(
        ORIGIN_OPEN_C
      );
    }
    expect(ORIGIN_OPEN_C).toBeGreaterThan(ORIGIN_OPEN_B);
  });

  it("最初に出るのは右上の十字と、右上の角から伸びる上と右の線だけ", () => {
    const steps = originSchedule(3, ORIGIN_OPEN_B);
    const first = steps
      .filter((step) => step.delay === 0)
      .map(keyOf)
      .sort();
    expect(first).toEqual(["cross:top-right", "line:right", "line:top"]);
  });

  it("上の線と下の線は右の端から伸び、右と左の線は上から下へ伸びる", () => {
    const steps = originSchedule(3, ORIGIN_OPEN_B);
    expect(find(steps, "line:top").reverse).toBe(true);
    expect(find(steps, "line:bottom").reverse).toBe(true);
    expect(find(steps, "line:right").reverse ?? false).toBe(false);
    expect(find(steps, "line:left").reverse ?? false).toBe(false);
  });

  it("線 → 面 → 文字の順に出始め、最後の角 (左下) は反対側の線より後に出る", () => {
    const steps = originSchedule(3, ORIGIN_OPEN_B);
    const lines = steps.filter((step) => step.part.kind === "line");
    const ground = find(steps, "ground");
    const items = steps.filter((step) => step.part.kind === "item");
    expect(Math.max(...lines.map((step) => step.delay))).toBeLessThan(
      ground.delay
    );
    expect(Math.min(...items.map((step) => step.delay))).toBeGreaterThan(
      ground.delay
    );
    expect(find(steps, "cross:bottom-left").delay).toBeGreaterThan(
      find(steps, "line:left").delay
    );
    // 起点の側の線は、反対側の線より先に伸び切る。
    expect(end(find(steps, "line:top"))).toBeLessThan(
      end(find(steps, "line:bottom"))
    );
  });

  it("項目は上から順に、同じ間隔でずれて出る", () => {
    const steps = originSchedule(4, ORIGIN_OPEN_C);
    const delays = [0, 1, 2, 3].map((i) => find(steps, `item:${i}`).delay);
    const gaps = delays.slice(1).map((delay, i) => delay - (delays[i] ?? 0));
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeCloseTo(gaps[0] ?? 0);
    }
  });
});
