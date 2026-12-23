/**
 * 出力窓 (#1213 / ADR 0081 決定 4)。プロジェクタに全画面で出す、文字を重ねない窓。
 *
 * **窓には名前を付けず、参照はこのクラスだけが持つ。** 作品は同じオリジンの受け側へ窓の名前では
 * 届かない。中身は同じオリジンの DOM として Cast の画面が直接組むので、作品が止まらなくなっても
 * 暗転と終了が効く。窓どうしの合図に `BroadcastChannel` や `localStorage` は使わない (作品が
 * 同じ仕組みに触れる余地を作らない)。
 */

import {
  RECEIVER_PATH,
  SKETCH_SANDBOX,
  parseReceiverMessage,
  type ReceiverState,
} from "@p5stage/shared";

import { OUTPUT_READY } from "./output-ready";

const OUTPUT_PATH = "/output";

/** 窓が閉じられたことを知らせるイベントは無いので、見に行く間隔。 */
const WATCH_INTERVAL_MS = 500;

export interface OutputEvents {
  onChange(): void;
  /** Cast を使えない環境になっていて、窓に映せなかった。 */
  onClosedByPhase(): void;
  onKeydown(event: KeyboardEvent): void;
}

export class OutputWindow {
  readonly #events: OutputEvents;
  #window: Window | null = null;
  #ready = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #receiver: HTMLIFrameElement | null = null;
  #receiverState: ReceiverState | null = null;
  #runOrigin: string | null = null;
  #black = false;

  constructor(events: OutputEvents) {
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

  /** 開く。操作 (クリック) の中で呼ぶ。塞がれたら false。 */
  open(): boolean {
    if (this.#window !== null) {
      this.#window.focus();
      return true;
    }
    this.#window = window.open(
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
      output.addEventListener("message", (event) => {
        if (event.origin !== this.#runOrigin) return;
        if (event.source !== this.#receiver?.contentWindow) return;
        const message = parseReceiverMessage(event.data);
        if (message === null) return;
        this.#receiverState = message.state;
        this.#events.onChange();
      });
    }
    this.#ready = true;
    this.#receiver?.remove();
    this.#receiver = null;
    this.#receiverState = null;
    if (this.#runOrigin !== null) {
      const receiver = document.createElement("iframe");
      receiver.className = "output-receiver";
      receiver.title = "投影する映像";
      receiver.setAttribute("sandbox", SKETCH_SANDBOX);
      receiver.inert = true;
      receiver.src = new URL(RECEIVER_PATH, this.#runOrigin).href;
      document.body.appendChild(receiver);
      this.#receiver = receiver;
    }
    this.#cover(output);
    this.#events.onChange();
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
    }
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
    this.#ready = false;
    this.#receiver = null;
    this.#receiverState = null;
    this.#events.onChange();
  }
}
