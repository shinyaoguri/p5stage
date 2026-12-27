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

export interface MainWindowEvents {
  /** 作品が画面に出た。 */
  onRendered(): void;
  /** 作品が止まらなくなった (true)・また応えた (false)。 */
  onStalled(stalled: boolean): void;
  onError(message: string): void;
  /** 上演の固定と違う値を作品が指定した (効いていない)。 */
  onCanvasFixed(setting: FixedCanvasSetting): void;
}

export class MainWindow {
  readonly #canvas: HTMLElement;
  readonly #events: MainWindowEvents;
  #host: PreviewHost | null = null;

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

  /** 作品を、まっさらなオリジンで動かす。前の作品は iframe ごと捨てる。 */
  load(program: Program, runOrigin: string): void {
    this.clear();
    this.#host = new PreviewHost(this.#canvas, {
      previewOrigin: runOrigin,
      // 許可は Cast のオリジンに残り、後で映す作品にも効く。他人の作品にはカメラなどを渡さない (#627)。
      allow: program.work.own ? SKETCH_ALLOW : SKETCH_VIEW_ALLOW,
      projected: true,
      onCanvasFixed: this.#events.onCanvasFixed,
      onRendered: this.#events.onRendered,
      onStalled: this.#events.onStalled,
      onError: this.#events.onError,
    });
    this.#host.run(program.files, program.assets);
  }

  sendKey(phase: "down" | "up", key: SketchKey): void {
    this.#host?.sendKey(phase, key);
  }

  clear(): void {
    this.#host?.dispose();
    this.#host = null;
  }
}
