/**
 * 保存できた版の実行結果を撮って送る役の共通部分。
 *
 * 作業中だけの画像 (#919 / ADR 0144 — `live-frame-sender.ts`) と、編集の回ごとの静止画
 * (#447 の段 2 / #1042 — `still-sender.ts`) が使う。どちらも登録サムネイルを上げる役
 * (`thumbnail-uploader.ts`) とは別で、作品の顔には触れない。違うのは送り先・間隔・大きさと、
 * 撮れた画像を送ってよいかの条件 ({@link FrameTarget}) だけ。
 *
 * - 撮るのは**保存できた版と、いま動いている中身が同じとき**だけ。呼ぶ側が両方を確かめた中身を
 *   渡し (`offer`)、撮る直前に `PreviewHost.capture` がもう一度確かめる (違えば撮らない)
 * - 保存が続いても `intervalMs` より細かくは撮らない。間に来た分は最後の 1 つだけを残し、
 *   **最後の保存は必ず撮る**
 * - 動き始めてすぐの白い画面を避けるため、渡されてから少し待って撮る
 * - 撮らない (`setActive(false)`) 間は撮らない。撮っている最中に止めたら送らない
 * - 失敗は黙って捨てる (編集の邪魔をしない)。回線・混雑の失敗だけ、次の間隔でもう一度送る
 */

import type { CaptureMedia, SketchFiles } from "@p5stage/shared";

/** 動き始めてから撮るまでの待ち。 */
export const FRAME_SETTLE_MS = 2_000;

/** 回線・混雑で送れなかったときに、同じ中身を撮り直して送る回数の上限。 */
export const FRAME_RETRY_LIMIT = 3;

/** 撮る対象。`files` は保存できた版の中身で、いま動いているものと同じ。 */
export interface FrameOffer {
  readonly sketchId: string;
  readonly revision: string;
  readonly files: SketchFiles;
}

/** 撮れた画像。 */
export interface CapturedFrame {
  readonly image: Blob;
  /**
   * 撮った文書が使った入力 (`PreviewHost.capture` — #1042)。無い・null は分からない
   * (古いランナー)。
   */
  readonly media?: readonly CaptureMedia[] | null;
}

export interface FrameSenderOptions {
  /** 今出ている描画を撮る。中身が違う・撮れなければ null (`PreviewHost.capture`)。 */
  capture(files: SketchFiles): Promise<CapturedFrame | null>;
  /** 送る大きさと形式に直す。直せなければ null。 */
  encode(image: Blob): Promise<Blob | null>;
  send?: typeof fetch;
}

/** 送り先ごとの決まり。 */
export interface FrameTarget {
  /** 撮る間隔の下限 (ミリ秒)。 */
  readonly intervalMs: number;
  /** 送る形式 (`Content-Type`)。 */
  readonly mime: string;
  /** 送る上限 (バイト)。超えたら送らない。 */
  readonly maxBytes: number;
  /** 送る URL。 */
  path(offer: FrameOffer): string;
  /** 撮れた画像を送ってよいか。無ければ送る。 */
  accepts?(captured: CapturedFrame): boolean;
  /** true なら、送れた版をこのタブでは二度送らない。 */
  readonly oncePerRevision?: boolean;
}

type SendResult = "sent" | "dropped" | "retry";

export class FrameSender {
  readonly #options: FrameSenderOptions;
  readonly #target: FrameTarget;
  readonly #send: typeof fetch;
  #active = false;
  #pending: FrameOffer | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #busy = false;
  #lastAt = Number.NEGATIVE_INFINITY;
  #retries = 0;
  /** 止めるたびに進む。撮っている最中に止めたものを送らないための番号。 */
  #turn = 0;
  /** 送れた版 (`oncePerRevision` のとき)。作品をまたいで同じ版は無いので版だけで持つ。 */
  readonly #sent = new Set<string>();

  constructor(options: FrameSenderOptions, target: FrameTarget) {
    this.#options = options;
    this.#target = target;
    this.#send = options.send ?? ((...args) => fetch(...args));
  }

  /** 撮るか。false にすると、待っている分も撮っている最中の分も捨てる。 */
  setActive(active: boolean): void {
    if (active === this.#active) return;
    this.#active = active;
    this.#turn += 1;
    this.#retries = 0;
    if (active) return;
    this.#pending = null;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** この中身を撮ってほしい。撮らない間・送り終えた版なら何もしない。 */
  offer(offer: FrameOffer): void {
    if (!this.#active) return;
    if (this.#target.oncePerRevision && this.#sent.has(offer.revision)) return;
    this.#pending = offer;
    this.#retries = 0;
    this.#schedule(FRAME_SETTLE_MS);
  }

  #schedule(wait: number): void {
    if (this.#busy || this.#pending === null) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    const due = this.#lastAt + this.#target.intervalMs - Date.now();
    this.#timer = setTimeout(
      () => {
        this.#timer = null;
        void this.#run();
      },
      Math.max(wait, due)
    );
  }

  async #run(): Promise<void> {
    const offer = this.#pending;
    if (offer === null || !this.#active || this.#busy) return;
    this.#pending = null;
    this.#busy = true;
    this.#lastAt = Date.now();
    const turn = this.#turn;
    let result: SendResult;
    try {
      result = await this.#deliver(offer, turn);
    } catch {
      // 回線が切れていた。
      result = "retry";
    }
    this.#busy = false;
    if (result === "sent" && this.#target.oncePerRevision) {
      this.#sent.add(offer.revision);
    }
    if (
      result === "retry" &&
      turn === this.#turn &&
      this.#pending === null &&
      this.#retries < FRAME_RETRY_LIMIT
    ) {
      this.#retries += 1;
      this.#pending = offer;
    }
    this.#schedule(FRAME_SETTLE_MS);
  }

  async #deliver(offer: FrameOffer, turn: number): Promise<SendResult> {
    const captured = await this.#options.capture(offer.files);
    if (captured === null || turn !== this.#turn) return "dropped";
    if (this.#target.accepts && !this.#target.accepts(captured)) {
      return "dropped";
    }
    const image = await this.#options.encode(captured.image);
    if (image === null || turn !== this.#turn) return "dropped";
    if (image.size === 0 || image.size > this.#target.maxBytes) {
      return "dropped";
    }

    const response = await this.#send(this.#target.path(offer), {
      method: "POST",
      headers: { "Content-Type": this.#target.mime },
      body: image,
    });
    if (response.ok) return "sent";
    return response.status === 429 || response.status >= 500
      ? "retry"
      : "dropped";
  }
}
