import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SketchStage } from "../../client/src/sketch-stage";

/**
 * ステージが触る分だけの iframe の代わり。`srcdoc` を入れると次のマイクロタスクで
 * `load` を出す (ブラウザでも代入の後に非同期で届く)。
 */
class FakeFrame {
  readonly style: Record<string, string> = {};
  className = "";
  readonly contentWindow = null;
  readonly contentDocument = null;
  readonly #listeners = new Set<() => void>();
  #srcdoc = "";

  setAttribute(): void {}

  addEventListener(_type: "load", listener: () => void): void {
    this.#listeners.add(listener);
  }

  removeEventListener(_type: "load", listener: () => void): void {
    this.#listeners.delete(listener);
  }

  get srcdoc(): string {
    return this.#srcdoc;
  }

  set srcdoc(value: string) {
    this.#srcdoc = value;
    queueMicrotask(() => {
      for (const listener of [...this.#listeners]) listener();
    });
  }
}

const RUN_OPTIONS = { transition: null, durationMs: 0 } as const;

beforeEach(() => {
  // 描画が止まっている文書として扱い、rAF を待たずに先へ進ませる。
  vi.stubGlobal("document", {
    visibilityState: "hidden",
    createElement: () => new FakeFrame(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function createStage(): { stage: SketchStage; retired: number[] } {
  const retired: number[] = [];
  const container = { appendChild: () => undefined };
  const stage = new SketchStage(container as unknown as HTMLElement, {
    onRetired: (generation) => retired.push(generation),
  });
  return { stage, retired };
}

describe("SketchStage の停止と世代 (#779)", () => {
  it("停止の世代より古い実行は、停止の後に準備を終えても表示しない", async () => {
    const { stage } = createStage();
    expect(await stage.run("<p>1</p>", 1, RUN_OPTIONS)).toBe(true);

    // 実行 2 はファイルの準備中 (まだステージに渡っていない) に停止 3 を受けた。
    stage.stop(3);
    expect(stage.activeGeneration()).toBeNull();
    expect(stage.accepts(2)).toBe(false);

    const swapped = vi.fn();
    const shown = await stage.run("<p>2</p>", 2, {
      ...RUN_OPTIONS,
      onSwapped: swapped,
    });
    expect(shown).toBe(false);
    expect(swapped).not.toHaveBeenCalled();
    expect(stage.activeGeneration()).toBeNull();
  });

  it("停止の後の新しい実行は表示できる", async () => {
    const { stage } = createStage();
    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    stage.stop(3);
    await stage.run("<p>2</p>", 2, RUN_OPTIONS);

    expect(stage.accepts(4)).toBe(true);
    const swapped = vi.fn();
    expect(
      await stage.run("<p>4</p>", 4, { ...RUN_OPTIONS, onSwapped: swapped })
    ).toBe(true);
    expect(swapped).toHaveBeenCalledOnce();
    expect(stage.activeGeneration()).toBe(4);
  });

  it("停止は表示していた実行を降ろす", async () => {
    const { stage, retired } = createStage();
    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    stage.stop(2);
    expect(retired).toEqual([1]);
  });

  it("届いた停止が受け付け済みの実行より古くても、世代を戻さない", async () => {
    const { stage } = createStage();
    await stage.run("<p>5</p>", 5, RUN_OPTIONS);
    stage.stop(3);
    expect(stage.accepts(4)).toBe(false);
    expect(stage.accepts(6)).toBe(true);
  });
});
