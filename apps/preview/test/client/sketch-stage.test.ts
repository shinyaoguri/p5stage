import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SketchStage } from "../../client/src/sketch-stage";

/**
 * ステージが触る分だけの iframe の代わり。`srcdoc` を入れると次のマイクロタスクで
 * `load` を出す (ブラウザでも代入の後に非同期で届く)。
 */
class FakeFrame {
  readonly style: Record<string, string> = {};
  className = "";
  /** フレームごとに別の窓 (送り主の見分けに使う)。 */
  readonly contentWindow = {};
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

/** ステージが作ったフレーム (作った順)。 */
let frames: FakeFrame[] = [];

beforeEach(() => {
  frames = [];
  // 描画が止まっている文書として扱い、rAF を待たずに先へ進ませる。
  vi.stubGlobal("document", {
    visibilityState: "hidden",
    createElement: () => {
      const frame = new FakeFrame();
      frames.push(frame);
      return frame;
    },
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

describe("SketchStage の使った入力 (#1042)", () => {
  /** そのフレームの文書が入力を使った知らせ。 */
  const windowOf = (index: number) =>
    frames[index]?.contentWindow as unknown as MessageEventSource;

  it("表示中の文書が使った入力を返し、実行し直すと数え直す", async () => {
    const { stage } = createStage();
    expect(stage.mediaInUse()).toBeNull();

    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    expect([...(stage.mediaInUse() ?? ["?"])]).toEqual([]);
    // 実行 1 は 2 枚目のフレーム (最初の読み込み先) に出ている。
    stage.noteMedia(windowOf(1), ["camera"]);
    const first = stage.mediaInUse();
    expect([...(first ?? [])]).toEqual(["camera"]);

    await stage.run("<p>2</p>", 2, RUN_OPTIONS);
    expect([...(stage.mediaInUse() ?? ["?"])]).toEqual([]);
    // 前の文書の集合を掴んだ撮影は、前の文書の分を持ち続ける。
    expect([...(first ?? [])]).toEqual(["camera"]);

    // 実行 3 はカメラを使った実行 1 と同じフレームに読み込まれる。前の文書の分を引き継がない。
    await stage.run("<p>3</p>", 3, RUN_OPTIONS);
    expect([...(stage.mediaInUse() ?? ["?"])]).toEqual([]);
    expect([...(first ?? [])]).toEqual(["camera"]);
  });

  it("読み込み中 (表に出る前) の文書が使った分も、出た後に数える", async () => {
    const { stage } = createStage();
    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    const running = stage.run("<p>2</p>", 2, RUN_OPTIONS);
    // 実行 2 は 1 枚目のフレームに読み込まれている。`setup` で使い始めた。
    stage.noteMedia(windowOf(0), ["microphone"]);
    expect([...(stage.mediaInUse() ?? ["?"])]).toEqual([]);
    await running;
    expect([...(stage.mediaInUse() ?? [])]).toEqual(["microphone"]);
  });

  it("ステージのフレームでない送り主の知らせは数えない", async () => {
    const { stage } = createStage();
    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    stage.noteMedia({} as MessageEventSource, ["camera"]);
    stage.noteMedia(null, ["camera"]);
    expect([...(stage.mediaInUse() ?? ["?"])]).toEqual([]);
  });

  it("止めたら何も表示していないので null", async () => {
    const { stage } = createStage();
    await stage.run("<p>1</p>", 1, RUN_OPTIONS);
    stage.noteMedia(windowOf(1), ["camera"]);
    stage.stop(2);
    expect(stage.mediaInUse()).toBeNull();
  });
});
