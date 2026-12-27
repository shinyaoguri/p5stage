/**
 * 主の窓 (#1213 / ADR 0081 決定 4)。上演の p5.js が動くのはここの 1 つだけ。
 *
 * 作品は仮想キャンバスと同じ大きさの iframe で動かし、見せるときに縮める。操作画面を狭くしても
 * 作品の `windowWidth` は変わらず、会場の映像に響かない。
 */

import {
  SKETCH_ALLOW,
  SKETCH_VIEW_ALLOW,
  type FixedCanvasSetting,
  type SketchKey,
} from "@p5stage/shared";

import { PreviewHost } from "../preview-host";
import type { Program } from "./cast-api";

/** 仮想キャンバス (CSS の画素)。 */
export const VIRTUAL_CANVAS = { width: 1920, height: 1080 } as const;

/** 仮想キャンバスを枠の中央に収める CSS の変形。 */
export function fitTransform(width: number, height: number): string {
  const scale = Math.min(
    width / VIRTUAL_CANVAS.width,
    height / VIRTUAL_CANVAS.height
  );
  const x = (width - VIRTUAL_CANVAS.width * scale) / 2;
  const y = (height - VIRTUAL_CANVAS.height * scale) / 2;
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

/** 次の実行環境とつながるまで待つ上限。 */
const CONNECT_TIMEOUT_MS = 15_000;

export interface MainWindowEvents {
  /** 作品が画面に出た。 */
  onRendered(): void;
  /** 作品が止まらなくなった (true)・また応えた (false)。 */
  onStalled(stalled: boolean): void;
  onError(message: string): void;
  /** 上演の固定と違う値を作品が指定した (効いていない)。 */
  onCanvasFixed(setting: FixedCanvasSetting): void;
  onExternalHost(host: string): void;
  onAssetsMissing(count: number): void;
}

export class MainWindow {
  readonly #canvas: HTMLElement;
  readonly #events: MainWindowEvents;
  #host: PreviewHost | null = null;
  #slot: HTMLElement | null = null;
  /** つながるのを待っているか、つながって出番を待っている実行環境。 */
  #next: { readonly host: PreviewHost; readonly slot: HTMLElement } | null =
    null;

  constructor(
    frame: HTMLElement,
    canvas: HTMLElement,
    events: MainWindowEvents
  ) {
    this.#canvas = canvas;
    this.#events = events;
    canvas.style.width = `${VIRTUAL_CANVAS.width}px`;
    canvas.style.height = `${VIRTUAL_CANVAS.height}px`;
    new ResizeObserver(() => {
      canvas.style.transform = fitTransform(
        frame.clientWidth,
        frame.clientHeight
      );
    }).observe(frame);
  }

  /**
   * まっさらなオリジンの実行環境を、今の作品の裏に用意する。つながらなければ false。
   *
   * 今の作品を先に捨てると、通信が切れていたときに会場が黒くなったまま戻せない (#835)。
   * 用意する間は次の作品を動かさないので、動いている作品はいつも 1 つ。
   */
  prepare(
    program: Program,
    runOrigin: string,
    signal: AbortSignal
  ): Promise<boolean> {
    this.#discardNext();
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const slot = this.#canvas.ownerDocument.createElement("div");
    slot.className = "cast-next";
    this.#canvas.appendChild(slot);
    const host = new PreviewHost(slot, {
      previewOrigin: runOrigin,
      onReady: () => resolve(true),
      // 許可は Cast のオリジンに残り、後で映す作品にも効く。他人の作品にはカメラなどを渡さない (#627)。
      allow: program.work.own ? SKETCH_ALLOW : SKETCH_VIEW_ALLOW,
      projected: true,
      onCanvasFixed: this.#events.onCanvasFixed,
      onExternalHost: this.#events.onExternalHost,
      onAssetsMissing: this.#events.onAssetsMissing,
      onRendered: this.#events.onRendered,
      onStalled: this.#events.onStalled,
      onError: this.#events.onError,
    });
    const next = { host, slot };
    this.#next = next;
    const stop = AbortSignal.any([
      signal,
      AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    ]);
    stop.addEventListener("abort", () => resolve(false));
    return promise.then((connected) => {
      if (!connected && this.#next === next) this.#discardNext();
      return connected;
    });
  }

  /** 用意した実行環境で作品を動かす。前の作品は iframe ごと捨てる。 */
  start(program: Program): void {
    const next = this.#next;
    if (next === null) return;
    this.#next = null;
    this.clear();
    next.slot.className = "";
    this.#host = next.host;
    this.#slot = next.slot;
    next.host.run(program.files, program.assets);
  }

  /**
   * 動いている作品の中身を、同じ実行環境のまま入れ替える (#1422)。次の絵が出るまで今の絵が残る。
   * オリジンを替えないので、前の版が置いたデータは残る (同じ作者の同じ作品に限って使う)。
   */
  update(program: Program): void {
    this.#host?.run(program.files, program.assets);
  }

  sendKey(phase: "down" | "up", key: SketchKey): void {
    this.#host?.sendKey(phase, key);
  }

  clear(): void {
    this.#discardNext();
    this.#host?.dispose();
    this.#slot?.remove();
    this.#host = null;
    this.#slot = null;
  }

  #discardNext(): void {
    this.#next?.host.dispose();
    this.#next?.slot.remove();
    this.#next = null;
  }
}
