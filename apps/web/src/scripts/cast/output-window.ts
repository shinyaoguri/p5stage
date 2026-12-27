/**
 * 出力窓 (#1213 / ADR 0081 決定 4)。プロジェクタに全画面で出す、文字を重ねない窓。
 *
 * **窓には名前を付けず、参照はこのクラスだけが持つ。** 作品は同じオリジンの受け側へ窓の名前では
 * 届かない。中身は同じオリジンの DOM として Cast の画面が直接組むので、作品が止まらなくなっても
 * 暗転と終了が効く。窓どうしの合図に `BroadcastChannel` や `localStorage` は使わない (作品が
 * 同じ仕組みに触れる余地を作らない)。
 */

import type {
  OutputLayout,
  ReceiverMetrics,
  ReceiverState,
  VenueMesh,
} from "@p5stage/shared";

import type { OutputView } from "./environment-check";
import { showCue, type Cue } from "./cue";
import { drawMark } from "./output-mark";
import { OUTPUT_READY } from "./output-ready";
import { ReceiverFrame } from "./receiver-frame";

const OUTPUT_PATH = "/output";

/** 窓が閉じられたことや、別の画面へ動いたことを知らせるイベントは無いので、見に行く間隔。 */
const WATCH_INTERVAL_MS = 500;

/** 受け側の知らせ (1 秒ごと) が途絶えたとみなすまで。窓が隠れると描画が止まる。 */
const QUIET_MS = 4000;

export interface OutputEvents {
  onChange(): void;
  /** Cast を使えない環境になっていて、窓に映せなかった。 */
  onClosedByPhase(): void;
  onKeydown(event: KeyboardEvent): void;
  onKeyup(event: KeyboardEvent): void;
  /** 窓からフォーカスが外れた。 */
  onBlur(): void;
}

export class OutputWindow {
  readonly #events: OutputEvents;
  #window: Window | null = null;
  #ready = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #receiver: ReceiverFrame | null = null;
  #receiverState: ReceiverState | null = null;
  #metrics: ReceiverMetrics | null = null;
  #metricsAt = 0;
  #view: OutputView | null = null;
  #runOrigin: string | null = null;
  #layout: OutputLayout;
  #mesh: VenueMesh | null = null;
  #black = false;
  #mark: number | null = null;
  #cue: Cue | null = null;
  /** 出している演出を片付ける。 */
  #dropCue: (() => void) | null = null;

  constructor(layout: OutputLayout, events: OutputEvents) {
    this.#layout = layout;
    this.#events = events;
    window.addEventListener("message", (event) => {
      if (event.origin !== window.location.origin) return;
      if (this.#window === null || event.source !== this.#window) return;
      if (event.data === OUTPUT_READY) this.#compose(this.#window);
    });
  }

  get isOpen(): boolean {
    return this.#window !== null;
  }

  get receiverState(): ReceiverState | null {
    return this.#receiverState;
  }

  /** 受け側が測った値。まだ届いていなければ null。途絶えたら fps は 0。 */
  get metrics(): ReceiverMetrics | null {
    return this.#metrics;
  }

  /** 窓の今の見え方。開いていなければ null。 */
  get view(): OutputView | null {
    return this.#view;
  }

  /** 開く。操作 (クリック) の中で呼ぶ。塞がれたら false。 */
  open(): boolean {
    if (this.#window !== null) {
      this.#window.focus();
      return true;
    }
    this.#window = window.open(
      // eslint-disable-next-line p5stage/both-languages -- 出力窓は、どちらの言語でも同じ文書
      OUTPUT_PATH,
      "_blank",
      "popup,width=960,height=540"
    );
    if (this.#window === null) return false;
    this.#timer = setInterval(() => this.#watch(), WATCH_INTERVAL_MS);
    this.#events.onChange();
    return true;
  }

  close(): void {
    this.#window?.close();
    this.#forget();
  }

  /** 映す作品のオリジンを替える。null なら何も映さない。 */
  show(runOrigin: string | null): void {
    this.#runOrigin = runOrigin;
    if (this.#window !== null && this.#ready) this.#compose(this.#window);
  }

  /** 映す並びを替える。窓を閉じても覚えておき、組み直すたびに使う。 */
  arrange(layout: OutputLayout, mesh: VenueMesh | null): void {
    this.#layout = layout;
    this.#mesh = mesh;
    this.#receiver?.arrange(layout, mesh);
    if (this.#window !== null && this.#ready) this.#drawMark(this.#window);
  }

  /** 見分けるための番号を、作品の手前に映す。null なら消す。作品はそのまま動く。 */
  mark(n: number | null): void {
    this.#mark = n;
    if (this.#window !== null && this.#ready) this.#drawMark(this.#window);
  }

  /** 幕間の演出を、作品の手前に出す (#873)。null なら作品に戻す。作品はそのまま動く。 */
  cue(cue: Cue | null): void {
    if (cue === this.#cue) return;
    this.#cue = cue;
    if (this.#window !== null && this.#ready) this.#drawCue(this.#window);
  }

  black(on: boolean): void {
    this.#black = on;
    if (this.#window !== null && this.#ready) this.#cover(this.#window);
  }

  /** 窓の中を組む。読み込みのたびに (再読み込みされても) 今の状態で組み直す。 */
  #compose(output: Window): void {
    const { document } = output;
    // 読み込み直した文書には、聞き手がまだ付いていない。
    if (document.body.dataset.composed !== "true") {
      document.body.dataset.composed = "true";
      document.addEventListener("dblclick", () => {
        if (document.fullscreenElement === null) {
          void document.documentElement.requestFullscreen();
        } else void document.exitFullscreen();
      });
      document.addEventListener("keydown", this.#events.onKeydown);
      document.addEventListener("keyup", this.#events.onKeyup);
      output.addEventListener("blur", this.#events.onBlur);
    }
    this.#ready = true;
    this.#receiver?.remove();
    this.#receiver = null;
    this.#receiverState = null;
    this.#metrics = null;
    this.#view = readView(output);
    if (this.#runOrigin !== null) {
      this.#receiver = new ReceiverFrame({
        view: output,
        container: document.body,
        place: "output",
        runOrigin: this.#runOrigin,
        layout: this.#layout,
        mesh: this.#mesh,
        onState: (state) => {
          this.#receiverState = state;
          this.#events.onChange();
        },
        onMetrics: (metrics) => {
          this.#metrics = metrics;
          this.#metricsAt = performance.now();
          this.#events.onChange();
        },
      });
    }
    this.#drawCue(output);
    this.#drawMark(output);
    this.#cover(output);
    this.#events.onChange();
  }

  /** 受け側の後に置くので作品より手前、暗転の覆いより奥になる。 */
  #drawMark({ document }: Window): void {
    let canvas = document.querySelector<HTMLCanvasElement>(".cast-mark");
    if (this.#mark === null) {
      canvas?.remove();
      return;
    }
    canvas ??= document.createElement("canvas");
    canvas.className = "cast-mark";
    document.body.appendChild(canvas);
    drawMark(canvas, this.#layout.output.size, this.#mark);
  }

  /** 見分ける番号より奥、作品より手前に置く。 */
  #drawCue(output: Window): void {
    this.#dropCue?.();
    this.#dropCue =
      this.#cue === null
        ? null
        : showCue(
            output,
            this.#cue,
            this.#layout.output.size,
            output.document.querySelector(".cast-mark")
          );
  }

  #cover(output: Window): void {
    output.document.documentElement.toggleAttribute("data-black", this.#black);
  }

  #watch(): void {
    if (this.#window === null) return;
    if (this.#window.closed) {
      this.#forget();
      return;
    }
    if (this.#refused(this.#window)) {
      this.close();
      this.#events.onClosedByPhase();
      return;
    }
    if (!this.#ready) return;
    const view = readView(this.#window);
    const moved = JSON.stringify(view) !== JSON.stringify(this.#view);
    const quiet =
      this.#metrics !== null &&
      this.#metrics.fps > 0 &&
      performance.now() - this.#metricsAt > QUIET_MS;
    if (!moved && !quiet) return;
    this.#view = view;
    if (quiet) this.#metrics = { ...this.#metrics!, fps: 0 };
    this.#events.onChange();
  }

  /** 段階を戻した環境の案内 (403) が出ているか。会場に文字を映したままにしない。 */
  #refused(output: Window): boolean {
    try {
      return output.document.querySelector("#cast-closed") !== null;
    } catch {
      // 窓の中で別のサイトへ移った。
      return false;
    }
  }

  #forget(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    this.#window = null;
    this.#dropCue = null;
    this.#ready = false;
    this.#receiver = null;
    this.#receiverState = null;
    this.#metrics = null;
    this.#view = null;
    this.#events.onChange();
  }
}

/** 窓の画素・拡大率・全画面か。中で別のサイトへ移っていたら null。 */
function readView(output: Window): OutputView | null {
  try {
    const { innerWidth, innerHeight, devicePixelRatio, screen } = output;
    return {
      size: {
        width: Math.round(innerWidth * devicePixelRatio),
        height: Math.round(innerHeight * devicePixelRatio),
      },
      scale: devicePixelRatio,
      // ブラウザや OS の全画面は `fullscreenElement` に出ないので、大きさでも見る。
      fullscreen:
        output.document.fullscreenElement !== null ||
        (innerWidth === screen.width && innerHeight === screen.height),
    };
  } catch {
    return null;
  }
}
