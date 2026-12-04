/**
 * トップページの見本スケッチ (#204)。
 *
 * 見本はサイトの入口で**誰に対しても勝手に動き出す**コードなので、見た目より先に
 * 「開いているだけで迷惑にならないこと」を固定する — 描く量が画面の大きさに
 * 比例しないこと、動きを減らす設定で止まること。
 *
 * p5.js そのものは読まない。グローバルモードの関数を数えるだけの偽物に差し替えて、
 * 見本のコードをそのまま実行する (文字列の一致ではなく振る舞いを見る)。
 */

import {
  DEFAULT_SKETCH_FILES,
  ENTRY_FILE,
  validateSketchFiles,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  HERO_SKETCH_CODE,
  HERO_SKETCH_FILE,
  HERO_SKETCH_FILES,
} from "../src/lib/home/hero-sketch";

interface FakeRun {
  /** `noLoop()` が呼ばれた回数。 */
  noLoopCalls: number;
  /** `frameRate()` に渡された値。 */
  frameRates: number[];
  /** `createCanvas()` に渡された大きさ。 */
  canvases: [number, number][];
  /** 図形を描く関数が呼ばれた回数 (draw をまたいで積む)。 */
  shapes: number;
  setup(): void;
  draw(): void;
}

/**
 * 見本を偽の p5.js の上で組み立てる。
 *
 * 見本が呼ぶ名前を引数として渡す。**ここに無い名前を見本が使えば ReferenceError で
 * 落ちる**ので、見本を書き換えたときはこの表も見直すことになる。
 */
function runHeroSketch(options: {
  width: number;
  height: number;
  reducedMotion: boolean;
}): FakeRun {
  const run: FakeRun = {
    noLoopCalls: 0,
    frameRates: [],
    canvases: [],
    shapes: 0,
    setup: () => undefined,
    draw: () => undefined,
  };

  const globals: Record<string, unknown> = {
    windowWidth: options.width,
    windowHeight: options.height,
    width: options.width,
    height: options.height,
    frameCount: 1,
    createCanvas: (w: number, h: number) => {
      run.canvases.push([w, h]);
    },
    resizeCanvas: () => undefined,
    frameRate: (fps: number) => {
      run.frameRates.push(fps);
    },
    noStroke: () => undefined,
    noLoop: () => {
      run.noLoopCalls += 1;
    },
    background: () => undefined,
    fill: () => undefined,
    circle: () => {
      run.shapes += 1;
    },
    // 値の中身は見ない。0〜1 を返すことだけ p5.js と揃える。
    noise: () => 0.5,
    max: Math.max,
    matchMedia: (query: string) => ({
      matches:
        options.reducedMotion && query.includes("prefers-reduced-motion"),
    }),
  };

  const names = Object.keys(globals);
  // 見本はリポジトリに持つ自分たちのコード。組み立てて関数を取り出すだけ。
  const build = new Function(
    ...names,
    `"use strict";\n${HERO_SKETCH_CODE}\nreturn { setup, draw };`
  ) as (...values: unknown[]) => { setup(): void; draw(): void };
  const sketch = build(...names.map((name) => globals[name]));

  run.setup = sketch.setup;
  run.draw = sketch.draw;
  return run;
}

/** 表示上の幅。全角は 2 と数える (等幅フォントでの見え方)。 */
function displayWidth(line: string): number {
  let width = 0;
  for (const char of line) width += (char.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
  return width;
}

describe("見本スケッチのファイル構成", () => {
  it("作品として通る構成で、既定テンプレートの sketch.js だけが違う", () => {
    expect(validateSketchFiles(HERO_SKETCH_FILES)).toEqual([]);

    expect(Object.keys(HERO_SKETCH_FILES).sort()).toEqual(
      Object.keys(DEFAULT_SKETCH_FILES).sort()
    );
    for (const name of Object.keys(DEFAULT_SKETCH_FILES)) {
      if (name === HERO_SKETCH_FILE) continue;
      expect(HERO_SKETCH_FILES[name]).toBe(DEFAULT_SKETCH_FILES[name]);
    }
    expect(HERO_SKETCH_FILES[HERO_SKETCH_FILE]).toBe(HERO_SKETCH_CODE);
    // 起点の HTML が読み込まないファイルを差し替えても、何も動かない。
    expect(HERO_SKETCH_FILES[ENTRY_FILE]).toContain(
      `<script src="${HERO_SKETCH_FILE}"></script>`
    );
  });

  it("ヒーローの枠に収まる行の長さに留める", () => {
    // 狭い画面の枠は半角 50 文字ぶんほど。はみ出た分は切れて読めない。
    for (const line of HERO_SKETCH_CODE.split("\n")) {
      expect(displayWidth(line), line).toBeLessThanOrEqual(50);
    }
  });
});

describe("見本スケッチの振る舞い", () => {
  it("枠いっぱいのキャンバスを作り、30fps に落とす", () => {
    const run = runHeroSketch({
      width: 640,
      height: 480,
      reducedMotion: false,
    });
    run.setup();

    expect(run.canvases).toEqual([[640, 480]]);
    expect(run.frameRates).toEqual([30]);
  });

  it("普段は描き続ける (noLoop を呼ばない)", () => {
    const run = runHeroSketch({
      width: 640,
      height: 480,
      reducedMotion: false,
    });
    run.setup();

    expect(run.noLoopCalls).toBe(0);
  });

  it("動きを減らす設定では、最初の 1 枚で止める", () => {
    const run = runHeroSketch({ width: 640, height: 480, reducedMotion: true });
    run.setup();

    expect(run.noLoopCalls).toBe(1);
    // 止めても最初の 1 枚は描ける (何も出ない枠にしない)。
    run.draw();
    expect(run.shapes).toBeGreaterThan(0);
  });

  it.each([
    ["スマホ幅の枠", 358, 268],
    ["広い画面の枠", 640, 480],
    ["4K の全画面", 3840, 2160],
  ])("1 フレームに描く数が大きさに比例しない (%s)", (_label, width, height) => {
    const run = runHeroSketch({ width, height, reducedMotion: false });
    run.setup();
    run.draw();

    // 何も描かないのも、数千個描くのも外す。
    expect(run.shapes).toBeGreaterThan(100);
    expect(run.shapes).toBeLessThanOrEqual(600);
  });

  it("幅 0 の枠でも止まらずに抜ける (隠れた iframe で起きる)", () => {
    const run = runHeroSketch({ width: 0, height: 0, reducedMotion: false });
    run.setup();
    run.draw();

    expect(run.shapes).toBe(0);
  });
});
