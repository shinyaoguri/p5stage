/**
 * 作品ページの同期購読 (Phase 4-2 / ADR 0017)。
 *
 * 受け取るのは**リビジョン SHA だけ**。中身をどう取って画面へ流すかは持たない
 * (それは `sketch-view.ts` の役目) — ここが持つのは「いつ・どの版へ切り替えるべきか」
 * と、接続を保ち続ける段取り。
 *
 * サーバ側は Durable Object で、hibernate から戻るたびに記憶を失う。つまり
 * **繋ぎ直した瞬間に版が進んでいたことは、あちらからは知らされない**。
 * 開くたびに現在の版を 1 回引いて追いつく (`#catchUp`)。
 */

import {
  LIVE_BUSY_CODE,
  LIVE_PING,
  LIVE_UNAVAILABLE_REASON,
  parseLiveMessage,
  type ReactionNotice,
} from "../../lib/live/message";
import { reactionRequest, type ReactionKind } from "../../lib/live/reactions";

/** 購読の状態。作品ページはこれを `data-live-state` に出す。 */
export type LiveState =
  /** 繋ぎにいっている (最初の接続・切れた後の待ち)。 */
  | "connecting"
  /** 繋がっていて、作者の保存に追従する。 */
  | "live"
  /** もう繋ぎにいかない (混雑・ページを離れた)。 */
  | "off";

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;

/** 最新の版を取れなかったときに取り直す回数。待ちは繋ぎ直しと同じで、使い切るまで 30 秒ほど。 */
export const RETRY_LIMIT = 5;

/**
 * 生存確認を送る間隔。
 *
 * 中間プロキシがアイドル接続を切る環境で、**切れて繋ぎ直すより ping を送る方が
 * 安い** (サーバ側は `setWebSocketAutoResponse` が返すので Durable Object は
 * 起きない = duration 課金が無い。再接続は 1 回まるごと要求として数えられる)。
 */
export const PING_INTERVAL_MS = 45_000;

/**
 * 次に繋ぎ直すまでの待ち時間。
 *
 * 指数で伸ばして上限で頭打ち。**そこから半分までの幅で散らす** — 同じ瞬間に
 * 切れた閲覧者が揃って戻ってくると、復旧しかけたところをもう一度倒しにいく。
 *
 * `jitter` は 0 以上 1 未満 (呼び出し側が `Math.random()` を渡す。テストのため
 * 引数にしてある)。
 */
export function reconnectDelay(attempt: number, jitter: number): number {
  const base = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
  return Math.round(base * (0.5 + jitter * 0.5));
}

/** 購読の URL。ページと同じオリジンの ws / wss にする。 */
export function liveUrl(origin: string, sketchId: string): string {
  const url = new URL(
    `/api/sketches/${encodeURIComponent(sketchId)}/live`,
    origin
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/** 今配信している版を尋ねる URL。 */
export function headUrl(sketchId: string): string {
  return `/api/sketches/${encodeURIComponent(sketchId)}/head`;
}

/** `before` より古い版の一覧を取る URL (#702)。 */
export function olderRevisionsUrl(
  sketchId: string,
  before: string,
  limit: number
): string {
  const query = new URLSearchParams({ before, limit: String(limit) });
  return `/api/sketches/${encodeURIComponent(sketchId)}/revisions?${query.toString()}`;
}

/** 1 つの版の中身を取る URL。 */
export function revisionUrl(sketchId: string, revision: string): string {
  return `/api/sketches/${encodeURIComponent(sketchId)}/revisions/${encodeURIComponent(revision)}`;
}

export interface LiveClientOptions {
  readonly sketchId: string;
  /**
   * つなぐ先。省けば作品ページの受け口。ここを指定した先は、つないだ直後に今の版を送ってくる
   * ものとして、`/head` には尋ねない (手元の同期 — #1422)。
   */
  readonly url?: string;
  /** 今画面に出ている版。ここから進んだ通知だけが意味を持つ。 */
  readonly revision: string | null;
  /**
   * 版を切り替える。**成功したときだけ resolve する**こと — 失敗を捕捉して
   * resolve すると、切り替えられていない版を「出した」と記録してしまい、
   * 次の通知まで画面が古いまま止まる。失敗した版は、間を空けて取り直す (`RETRY_LIMIT` 回まで)。
   */
  applyRevision(revision: string): Promise<void>;
  onState?(state: LiveState): void;
  /**
   * 作品がいまライブ中か (#205 / ADR 0037)。繋いだ直後に今の姿が 1 回、その後は
   * 作者の出入りのたびに届く。切れている間は届かない (最後に届いた姿のまま)。
   *
   * `viewers` はライブ中のときの閲覧者の接続の数 (このページを含む — #205 第 4 段)。
   * 閲覧者の出入りのたびにも届く。ライブ中でない・読めないときは null。
   */
  onBroadcast?(live: boolean, viewers: number | null): void;
  /**
   * いまリアクションを受け付けていて、このページから送れるか (#206 / ADR 0039)。
   * 繋いだ直後 (ライブ中なら) と、作者が受け付けを切り替えたとき・作者の出入りのたびに
   * 届く。**繋がっていない間は false** (送っても届かないので送る UI を引っ込める)。
   */
  onReactions?(open: boolean): void;
  /** 誰かがリアクションを送った (自分が送った分も届く)。 */
  onReaction?(reaction: ReactionNotice): void;
  /**
   * 作者のエディタのタブがどれも隠れているか (#873)。作者本人の Cast の窓にだけ届く。
   * **繋がっていない間は分からないので false。**
   */
  onEditor?(hidden: boolean): void;
}

export class LiveClient {
  readonly #options: LiveClientOptions;
  #socket: WebSocket | null = null;
  #revision: string | null;
  #attempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** 続けて取り直した回数。新しい知らせか成功で 0 に戻す。 */
  #retries = 0;
  /** 自分から閉じた。以降は繋ぎ直さない。 */
  #stopped = false;
  /** 切り替えの最中。着地するまで次を走らせない。 */
  #applying = false;
  /** 切り替えの最中に来た、もっと新しい版。 */
  #queued: string | null = null;

  constructor(options: LiveClientOptions) {
    this.#options = options;
    this.#revision = options.revision;
    this.#connect();
  }

  /** ページを離れる。 */
  dispose(): void {
    this.#stopped = true;
    this.#clearTimers();
    this.#socket?.close();
    this.#socket = null;
    this.#emit("off");
  }

  /**
   * リアクションを送る (#206)。送れた (繋がっていた) なら true。
   *
   * 送り主は付けない — 誰が送ったかはサーバが接続から知っている。受け付けていない・
   * 間隔を守っていない分はサーバが黙って捨てる。間隔は呼び出し側 (ボタン) が守る。
   */
  react(kind: ReactionKind): boolean {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false;
    this.#socket.send(reactionRequest(kind));
    return true;
  }

  #connect(): void {
    if (this.#stopped) return;
    this.#emit("connecting");

    const socket = new WebSocket(
      this.#options.url ??
        liveUrl(window.location.origin, this.#options.sketchId)
    );
    this.#socket = socket;

    socket.addEventListener("open", () => {
      this.#attempt = 0;
      this.#retries = 0;
      this.#emit("live");
      this.#startPing();
      // 繋がっていない間に進んだ版を取る。**知らせは取りこぼしても、ここで回復する**。
      if (this.#options.url === undefined) void this.#catchUp();
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      const message = parseLiveMessage(event.data);
      // 生存確認の応答も、壊れた値もここに来る。どちらも捨てるだけ。
      if (message?.type === "revision") this.#notified(message.revision);
      else if (message?.type === "broadcast") {
        this.#options.onBroadcast?.(message.live, message.viewers);
      } else if (message?.type === "reactions") {
        this.#options.onReactions?.(message.accepting && message.canSend);
      } else if (message?.type === "reaction") {
        this.#options.onReaction?.(message);
      } else if (message?.type === "editor") {
        this.#options.onEditor?.(message.hidden);
      }
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      this.#clearTimers();
      this.#socket = null;
      // 混雑で断られた。繋ぎ直しても同じなので諦める — **作品ページは普通に
      // 見えていて、追従しないだけ**。
      if (event.code === LIVE_BUSY_CODE) {
        // 混雑ではなく、この環境でライブを見られなくなった (#1182)。もう知らせは届かないので、
        // 開いたままの画面に残る「ライブ」の印をここで外す。
        if (event.reason === LIVE_UNAVAILABLE_REASON) {
          this.#options.onBroadcast?.(false, null);
        }
        this.#emit("off");
        return;
      }
      this.#scheduleReconnect();
    });
  }

  #scheduleReconnect(): void {
    if (this.#stopped) return;
    this.#emit("connecting");

    const delay = reconnectDelay(this.#attempt, Math.random());
    this.#attempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, delay);
  }

  #startPing(): void {
    this.#pingTimer = setInterval(() => {
      if (this.#socket?.readyState === WebSocket.OPEN) {
        this.#socket.send(LIVE_PING);
      }
    }, PING_INTERVAL_MS);
  }

  #clearTimers(): void {
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    if (this.#pingTimer !== null) clearInterval(this.#pingTimer);
    this.#reconnectTimer = null;
    this.#pingTimer = null;
    this.#clearRetry();
  }

  #clearRetry(): void {
    if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  /**
   * 取れなかったものを、間を空けて取り直す。
   *
   * 購読は繋がったままなので、ここで取り直さないと、次の保存まで古い版のまま残る (#1548)。
   * 切れている間は要らない — 繋ぎ直したところで追いつく。
   */
  #retry(again: () => void): void {
    if (this.#stopped || this.#socket === null) return;
    if (this.#retries >= RETRY_LIMIT) return;
    this.#clearRetry();
    const delay = reconnectDelay(this.#retries, Math.random());
    this.#retries += 1;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      again();
    }, delay);
  }

  /** 新しい版の知らせ。取り直しの回数を数え直す。 */
  #notified(revision: string): void {
    this.#retries = 0;
    this.#accept(revision);
  }

  /**
   * 今の版を尋ねて、進んでいたら追いつく。
   *
   * **答えが返るまでに版が動いていたら捨てる。** 引いている最中に知らせが来る
   * ことがあり、その場合こちらの答えはもう古い。SHA には前後関係が無いので、
   * 遅れて着いた古い答えをそのまま当てると**画面が巻き戻る**。
   */
  async #catchUp(): Promise<void> {
    const before = this.#revision;
    // 待つ間に知らせが来ていたら、そちらが新しい。尋ね直さない。
    const again = () => {
      if (this.#revision === before && !this.#applying) {
        this.#retry(() => void this.#catchUp());
      }
    };
    try {
      const response = await fetch(headUrl(this.#options.sketchId));
      if (!response.ok) {
        // 作品が無い・見られない (4xx) は、尋ね直しても変わらない。
        if (response.status >= 500) again();
        return;
      }
      const body = (await response.json()) as { revision?: unknown };
      if (typeof body.revision !== "string") return;
      if (this.#revision !== before || this.#applying) return;
      this.#accept(body.revision);
    } catch {
      again();
    }
  }

  /**
   * 版を受け取る。
   *
   * 同じ版は捨てる (開いた直後に自分が出している版が流れてくる)。切り替えの
   * 最中なら覚えておき、着地してから続ける — **並行して走らせると、遅い方の
   * 古い版が後から画面に出る**。
   */
  #accept(revision: string): void {
    // 待っていた取り直しは古い版のもの。残すと、後から巻き戻る。
    this.#clearRetry();
    if (revision === this.#revision) return;

    if (this.#applying) {
      this.#queued = revision;
      return;
    }
    void this.#apply(revision);
  }

  async #apply(revision: string): Promise<void> {
    this.#applying = true;
    let failed = false;
    try {
      await this.#options.applyRevision(revision);
      this.#revision = revision;
      this.#retries = 0;
    } catch {
      // 出せなかった版は覚えない。
      failed = true;
    } finally {
      this.#applying = false;
    }

    const queued = this.#queued;
    this.#queued = null;
    if (queued !== null) {
      if (queued !== this.#revision) await this.#apply(queued);
    } else if (failed) {
      this.#retry(() => this.#accept(revision));
    }
  }

  #emit(state: LiveState): void {
    // 繋がっていない間は送れない。繋がれば DO が今の姿を送ってくる。
    if (state !== "live") {
      this.#options.onReactions?.(false);
      this.#options.onEditor?.(false);
    }
    this.#options.onState?.(state);
  }
}
