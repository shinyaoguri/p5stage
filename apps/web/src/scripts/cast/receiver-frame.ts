/**
 * 受け側の iframe (#1213・#1225 / ADR 0081 決定 4)。出力窓と、操作画面のマッピングの枠で使う。
 *
 * 映す並びはこちらが持ち、読み込みが済んだときと変わったときに送る。受け側からは表示の状態の
 * 言い換えと、測った値だけを受け取る。
 */

import {
  SKETCH_SANDBOX,
  envelope,
  parseReceiverMessage,
  receiverUrl,
  type LayoutMessage,
  type OutputLayout,
  type ReceiverMetrics,
  type ReceiverPlace,
  type ReceiverState,
  type VenueMesh,
  type VenueMessage,
} from "@p5stage/shared";

import { castMessages } from "../../lib/i18n/cast";
import { pageLocale } from "../ui/page-locale";

export interface ReceiverOptions {
  /** 置く窓。出力窓は操作画面とは別の窓。 */
  readonly view: Window;
  readonly container: HTMLElement;
  readonly place: ReceiverPlace;
  readonly runOrigin: string;
  readonly layout: OutputLayout;
  /** 並びが模型を使うなら、その三角形。 */
  readonly mesh: VenueMesh | null;
  onState?(state: ReceiverState): void;
  onMetrics?(metrics: ReceiverMetrics): void;
}

export class ReceiverFrame {
  readonly #iframe: HTMLIFrameElement;
  readonly #runOrigin: string;
  readonly #listening = new AbortController();
  #layout: OutputLayout;
  #mesh: VenueMesh | null;
  /** 受け側へ送り済みの模型。 */
  #sent: VenueMesh | null = null;
  #loaded = false;

  constructor(options: ReceiverOptions) {
    const { view, container, place, runOrigin, layout, mesh } = options;
    this.#runOrigin = runOrigin;
    this.#layout = layout;
    this.#mesh = mesh;

    const iframe = view.document.createElement("iframe");
    iframe.className = "cast-receiver";
    iframe.title = castMessages(pageLocale()).picture;
    iframe.setAttribute("sandbox", SKETCH_SANDBOX);
    iframe.inert = true;
    iframe.src = receiverUrl(runOrigin, place);
    iframe.addEventListener("load", () => {
      this.#loaded = true;
      this.#sent = null;
      this.#post();
    });
    view.addEventListener(
      "message",
      (event) => {
        if (event.origin !== runOrigin) return;
        if (event.source !== iframe.contentWindow) return;
        const message = parseReceiverMessage(event.data);
        if (message?.type === "receiver-state") {
          options.onState?.(message.state);
        } else if (message?.type === "receiver-metrics") {
          options.onMetrics?.(message.metrics);
        }
      },
      { signal: this.#listening.signal }
    );
    this.#iframe = iframe;
    container.appendChild(iframe);
  }

  /** 映す並びを替える。読み込みの途中なら、済んでから送る。 */
  arrange(layout: OutputLayout, mesh: VenueMesh | null): void {
    this.#layout = layout;
    this.#mesh = mesh;
    if (this.#loaded) this.#post();
  }

  remove(): void {
    this.#listening.abort();
    this.#iframe.remove();
  }

  #post(): void {
    const send = (message: LayoutMessage | VenueMessage) =>
      this.#iframe.contentWindow?.postMessage(
        envelope(message),
        this.#runOrigin
      );
    // 並びは模型の番号を指すので、模型を先に送る。
    if (this.#mesh !== null && this.#mesh !== this.#sent) {
      send({ type: "venue", mesh: this.#mesh });
      this.#sent = this.#mesh;
    }
    send({ type: "layout", layout: this.#layout });
  }
}
