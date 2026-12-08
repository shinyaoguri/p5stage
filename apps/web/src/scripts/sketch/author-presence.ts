/**
 * エディタから同期チャネルへ、作者として繋ぐ (#205 / ADR 0037)。
 *
 * **繋いでいる間が「ライブ」。** 始める・終えるのボタンは無く、作者が自分の公開作品を
 * エディタで開いている間はここが繋ぎっぱなしにする。サーバ側 (Durable Object) が
 * その始まりと終わりを一覧用のフラグとして D1 に書く。
 *
 * ここが持つのは「どの作品に繋ぐべきか」と、接続を保ち続ける段取り。受け取るのは
 * 今の閲覧者の数 (#205 第 4 段) と、閲覧者のリアクションとその受け付けの設定
 * (#206)。版の知らせも流れてくるが、作者は自分の版を既に持っているので捨てる。
 */

import {
  LIVE_BUSY_CODE,
  LIVE_ENDED_CODE,
  LIVE_PING,
  parseLiveMessage,
  type ReactionNotice,
} from "../../lib/live/message";
import { PRESENCE_PING_SECONDS } from "../../lib/live/presence";
import type { Visibility } from "../../lib/sketches/sketch";

import { reconnectDelay } from "./live-client";

/** エディタが今開いているものの、ライブに関わる状態。 */
export interface BroadcastState {
  /** 開いている作品。まだ器が無ければ null。 */
  readonly sketchId: string | null;
  /** 一度でも保存してあるか (Gist が付いているか)。 */
  readonly saved: boolean;
  readonly visibility: Visibility;
  /** Gist が消えて凍結した作品か (ADR 0026)。 */
  readonly frozen: boolean;
}

/**
 * 作者として繋ぐ作品。繋がないなら null。
 *
 * 繋ぐのは**保存済みの公開作品を、凍結していない状態で開いているとき**だけ。
 * サーバも同じ条件で確かめるので (`canBroadcast`)、ここは「断られると分かっている
 * 接続を張らない」ための足切り — 既定の公開範囲は限定公開で、エディタを開く人の
 * 多くはライブにならない。その全員が繋ぐと、誰も見ない Durable Object が人数ぶん起きる。
 */
export function broadcastTarget(state: BroadcastState): string | null {
  if (state.sketchId === null) return null;
  if (!state.saved || state.frozen) return null;
  return state.visibility === "public" ? state.sketchId : null;
}

/** 作者として繋ぐ URL。ページと同じオリジンの ws / wss にする。 */
export function authorLiveUrl(origin: string, sketchId: string): string {
  const url = new URL(
    `/api/sketches/${encodeURIComponent(sketchId)}/live/author`,
    origin
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/** 接続の状態。エディタはこれを `data-broadcast` に出す。 */
export type AuthorPresenceState =
  /** 繋ぐ作品が無い (未保存・限定公開・凍結)。 */
  | "off"
  /** 繋ぎにいっている (最初の接続・切れた後の待ち)。 */
  | "connecting"
  /** 繋がっている。 */
  | "connected"
  /** 断られた (ライブにできない作品・混雑)。作品の状態が変わるまで繋ぎにいかない。 */
  | "refused";

export interface AuthorPresenceOptions {
  /**
   * 生存確認を送る間隔。サーバはこの 3 回ぶん途絶えた接続を失効させるので
   * (`presenceTiming`)、**サーバと同じ設定から導いた値**を渡すこと。
   */
  readonly pingIntervalMs: number;
  onState?(state: AuthorPresenceState): void;
  /**
   * 今この作品を見ている閲覧者の接続の数 (#205 第 4 段)。作者自身 (エディタ) は
   * 数えない。繋がっている間、閲覧者の出入りのたびに届く。**繋がっていない間は
   * null** (最後に届いた数は古いので出さない)。
   */
  onViewers?(viewers: number | null): void;
  /**
   * この作品でリアクションを受け付ける設定か (#206 / ADR 0039)。DO が D1 から読み直した
   * 値で、作者が繋いだ直後と、どこかのタブで切り替えたときに届く。スイッチの表示を
   * 揃えるのに使う。
   */
  onReactionsSetting?(enabled: boolean): void;
  /** 閲覧者がリアクションを送った。 */
  onReaction?(reaction: ReactionNotice): void;
}

/**
 * 生存確認の間隔を読む。読めなければ既定。
 *
 * 値はページの属性から来る (`data-presence-ping-ms`)。**読めない値をそのまま
 * `setInterval` に渡すと間隔 0 として扱われ、生存確認を絶え間なく送り続ける**ので、
 * 正の数でなければ既定へ倒す。
 */
export function pingIntervalFrom(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : PRESENCE_PING_SECONDS * 1000;
}

export class AuthorPresence {
  readonly #options: AuthorPresenceOptions;
  #target: string | null = null;
  /** `setTarget` が一度でも呼ばれたか。最初の状態を必ず知らせるため。 */
  #announced = false;
  #socket: WebSocket | null = null;
  #attempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: AuthorPresenceOptions) {
    this.#options = options;
  }

  /**
   * 繋ぐ作品を決める。null なら切る。
   *
   * 同じ作品をもう一度渡しても何もしない (保存のたびに呼ばれる)。**断られた後も
   * 同じ作品なら繋ぎ直さない** — 断られた理由は作品の状態で、状態が変われば
   * 呼び出し側が渡す値も変わる (限定公開 → null → 公開でもう一度 ID)。
   *
   * **最初の 1 回は同じ値でも状態を知らせる。** 初めの対象は null なので、最初に
   * null (限定公開の作品・未保存) を渡されたときに黙ると、状態が一度も出ない。
   */
  setTarget(sketchId: string | null): void {
    if (sketchId === this.#target && this.#announced) return;
    this.#announced = true;
    this.#target = sketchId;
    this.#teardown();
    this.#attempt = 0;

    if (sketchId === null) {
      this.#emit("off");
      return;
    }
    this.#connect(sketchId);
  }

  /** ページを離れる。 */
  dispose(): void {
    this.setTarget(null);
  }

  #connect(sketchId: string): void {
    this.#emit("connecting");

    const socket = new WebSocket(
      authorLiveUrl(window.location.origin, sketchId)
    );
    this.#socket = socket;

    socket.addEventListener("open", () => {
      // 切り替えた後に開いた古い接続。もう持ち主がいない。
      if (this.#socket !== socket) return;
      this.#attempt = 0;
      this.#emit("connected");
      this.#startPing(socket);
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.#socket !== socket) return;
      const message = parseLiveMessage(event.data);
      // 生存確認の応答・版の知らせ・壊れた値は捨てる。
      if (message?.type === "broadcast") {
        this.#options.onViewers?.(message.live ? message.viewers : null);
      } else if (message?.type === "reactions") {
        this.#options.onReactionsSetting?.(message.accepting);
      } else if (message?.type === "reaction") {
        this.#options.onReaction?.(message);
      }
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      if (this.#socket !== socket) return;
      this.#clearTimers();
      this.#socket = null;

      // ライブにできない作品・混雑。繋ぎ直しても同じなので、作品が変わるまで待つ。
      if (event.code === LIVE_ENDED_CODE || event.code === LIVE_BUSY_CODE) {
        this.#emit("refused");
        return;
      }
      // それ以外 (回線の瞬断・サーバ側の入れ替え・生存確認の途絶で切られた) は
      // 繋ぎ直す。繋ぎ直せば、サーバ側のフラグもそこで立て直される。
      this.#scheduleReconnect(sketchId);
    });
  }

  #scheduleReconnect(sketchId: string): void {
    this.#emit("connecting");

    const delay = reconnectDelay(this.#attempt, Math.random());
    this.#attempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      // 待っている間に作品が変わっていたら、`setTarget` がこのタイマーを消している。
      this.#connect(sketchId);
    }, delay);
  }

  /**
   * 生存確認。**これが途絶えると、サーバは回線が切れたとみなしてライブを終える。**
   *
   * サーバ側は `setWebSocketAutoResponse` が返すので Durable Object は起きない
   * (ADR 0017)。応答が返らないことはここでは見張らない — 切れたことはブラウザの
   * close イベントで分かり、分からない切れ方はサーバ側が失効で検出する。
   */
  #startPing(socket: WebSocket): void {
    this.#pingTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(LIVE_PING);
    }, this.#options.pingIntervalMs);
  }

  #clearTimers(): void {
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    if (this.#pingTimer !== null) clearInterval(this.#pingTimer);
    this.#reconnectTimer = null;
    this.#pingTimer = null;
  }

  /** 今の接続と予約を片付ける。閉じた知らせは、持ち主を外してあるので処理されない。 */
  #teardown(): void {
    this.#clearTimers();
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
  }

  #emit(state: AuthorPresenceState): void {
    // 繋がっていない間の数は古い。繋がれば DO が今の数を送ってくる。
    if (state !== "connected") this.#options.onViewers?.(null);
    this.#options.onState?.(state);
  }
}
