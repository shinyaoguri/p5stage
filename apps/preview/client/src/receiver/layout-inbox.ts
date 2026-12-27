/**
 * cast の画面から届く並びの受け口 (#1225 / ADR 0081 の追記)。
 *
 * 受け側は作品と同じオリジンにあるので、作品のコードも `postMessage` や、作ったイベントの配送で
 * 似た知らせを届けられる。ブラウザが配った、cast の画面からの知らせだけを読む。
 */

import {
  parseLayoutMessage,
  parseVenueMessage,
  type OutputLayout,
  type VenueMesh,
} from "@p5stage/shared";

type Incoming = Pick<MessageEvent, "isTrusted" | "origin" | "source" | "data">;

export class LayoutInbox {
  readonly #origin: string;
  readonly #sender: unknown;
  #latest: OutputLayout | null = null;
  #venue: VenueMesh | null = null;

  /** `sender` は cast の操作画面の窓。出力窓の中でも、送るのは操作画面。 */
  constructor(origin: string, sender: unknown) {
    this.#origin = origin;
    this.#sender = sender;
  }

  /** 最後に届いた正しい並び。まだ無ければ null。 */
  get latest(): OutputLayout | null {
    return this.#latest;
  }

  /** 最後に届いた模型。並びより先に届く。まだ無ければ null。 */
  get venue(): VenueMesh | null {
    return this.#venue;
  }

  /** 読めない並びは捨てる。直前の並びで映し続けられる。 */
  receive(event: Incoming): void {
    if (!event.isTrusted) return;
    if (event.origin !== this.#origin || event.source !== this.#sender) return;
    this.#latest = parseLayoutMessage(event.data) ?? this.#latest;
    this.#venue = parseVenueMessage(event.data) ?? this.#venue;
  }
}
