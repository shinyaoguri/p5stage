/**
 * トップページのヒーローで見本スケッチを動かす (#204)。
 *
 * 実行は作品ページやエディタと同じ**別オリジンの実行 iframe** (`PreviewHost` —
 * 要件 5.1 / ADR 0007)。ここが足すのは「いつ動かすか」だけ。
 *
 * - **ページの読み込みが終わってから始める。** iframe は中で p5.js を CDN から読む。
 *   読み込み中に置くと、その取得が終わるまでページ全体の `load` が延びる
 * - **見えている間だけ動かす。** 画面の外へ出たら止め、戻ってきたら最初から動かす。
 *   入口のページを開いたまま下を読んでいる間、見えないスケッチに CPU を使わない
 *
 * 動きを減らす設定 (`prefers-reduced-motion`) は見本のコード側が受け持つ
 * (`lib/home/hero-sketch.ts` — 最初の 1 枚で止まる)。タブが裏に回ったときは
 * ブラウザが描画を止めるので、ここでは何もしない。
 */

import { SKETCH_VIEW_ALLOW, type SketchFiles } from "@p5stage/shared";

import { PreviewHost } from "../preview-host";

export interface HeroStageOptions {
  /** 実行環境のオリジン。本体と別であることはサーバ側で検証済みのものを渡す。 */
  readonly previewOrigin: string;
  /** 動かす見本。 */
  readonly files: SketchFiles;
}

/**
 * 見本の状態。`data-state` として器に書く (CSS と E2E が読む)。
 *
 * - `running` … 見本が画面に出ている
 * - `paused` … 画面の外に出たので止めた
 *
 * 属性が無い間は、まだ 1 度も画面に出ていない。
 */
export type HeroStageState = "running" | "paused";

export function startHeroStage(
  stage: HTMLElement,
  options: HeroStageOptions
): void {
  let host: PreviewHost | null = null;
  /** 今、動かしていることになっているか (止めた後に遅れて届く返事を捨てる)。 */
  let playing = false;

  const setState = (state: HeroStageState): void => {
    stage.dataset.state = state;
  };

  const play = (): void => {
    if (playing) return;
    playing = true;
    // **ホストは持ち続ける。** 止めるたびに iframe を捨てると、戻ってくるたびに
    // ランナーとのハンドシェイクからやり直しになる。
    host ??= new PreviewHost(stage, {
      previewOrigin: options.previewOrigin,
      // カメラ・マイク・MIDI は委譲しない (#627)。トップでは許す操作も出さない —
      // 使う作品は作品ページで閲覧者が許してから動かす。
      allow: SKETCH_VIEW_ALLOW,
      onRendered: () => {
        if (playing) setState("running");
      },
    });
    host.run(options.files);
  };

  const pause = (): void => {
    if (!playing) return;
    playing = false;
    host?.stop();
    setState("paused");
  };

  const watch = (): void => {
    // 見えているかを知る手段が無い環境では、止める判断ができない。動かしておく。
    if (typeof IntersectionObserver === "undefined") {
      play();
      return;
    }
    new IntersectionObserver((entries) => {
      // 溜まった通知のうち、最後のものが今の状態。
      const latest = entries[entries.length - 1];
      if (latest === undefined) return;
      if (latest.isIntersecting) play();
      else pause();
    }).observe(stage);
  };

  if (document.readyState === "complete") watch();
  else window.addEventListener("load", watch, { once: true });
}
