/**
 * エディタから同期チャネルへ、作者として繋ぐ (#205 / ADR 0037)。
 *
 * **繋ぐのは在席のため。** 作者が保存済みの自分の作品をエディタで開いている間は、
 * 公開範囲を問わずここが繋ぎっぱなしにする。**ライブはその上で作者が選ぶ**
 * (「共有」のメニューの「ライブを始める」— #691 / ADR 0108 が ADR 0037 決定 1 の
 * 自動開始を覆した)。選択はこの接続で送り (`setLive`)、サーバ側 (Durable Object) が
 * ライブの始まりと終わりを一覧用のフラグとして D1 に書く。
 *
 * ここが持つのは「どの作品に繋ぐべきか」と、接続を保ち続ける段取りと、ライブの選択。
 * 受け取るのはライブ中か・今の閲覧者の数 (#205 第 4 段) と、閲覧者のリアクションと
 * その受け付けの設定 (#206)。版の知らせも流れてくるが、作者は自分の版を既に持って
 * いるので捨てる。
 */

import {
  LIVE_BUSY_CODE,
  LIVE_ENDED_CODE,
  LIVE_PING,
  editorNotice,
  liveFrameRequest,
  liveRequest,
  parseLiveMessage,
  studioShareRequest,
  type LiveScope,
  type ReactionNotice,
} from "../../lib/live/message";
import {
  PRESENCE_PING_SECONDS,
  type AuthorPresenceState,
} from "../../lib/live/presence";
import type { Visibility } from "../../lib/sketches/sketch";

import { reconnectDelay } from "./live-client";

export type { AuthorPresenceState } from "../../lib/live/presence";

/** エディタが今開いているものの、ライブに関わる状態。 */
export interface BroadcastState {
  /** 開いている作品。まだ器が無ければ null。 */
  readonly sketchId: string | null;
  /** 一度でも保存してあるか (Gist が付いているか)。 */
  readonly saved: boolean;
  readonly visibility: Visibility;
  /** Gist が消えて凍結した作品か (ADR 0026)。 */
  readonly frozen: boolean;
  /**
   * スタジオに結び付いた作品か (#858 / ADR 0131 — ADR 0090 決定 2 の線)。限定公開でも、
   * 結び付いていればスタジオの所属者にだけ見せるライブを始められる。
   */
  readonly studioTied: boolean;
  /**
   * 「作業中を見せ合う」コレクションで結び付いた作品か (#859 / ADR 0131 決定 7)。真なら、
   * エディタで開いている間は選ばなくても所属者に見える (作者はその回だけ止められる)。
   */
  readonly studioShared: boolean;
}

/**
 * 作者として繋ぐ (在席する) 作品。繋がないなら null。
 *
 * 繋ぐのは**保存済みの作品を、凍結していない状態で開いているとき**。公開範囲は問わない
 * (#691 / ADR 0108 — 在席は作者がエディタで開いている間を知るためのもので、限定公開でも
 * 要る)。サーバも同じ条件で確かめるので (`canAttend`)、ここは「断られると分かっている
 * 接続を張らない」ための足切り。
 */
export function presenceTarget(state: BroadcastState): string | null {
  if (state.sketchId === null) return null;
  if (!state.saved || state.frozen) return null;
  return state.sketchId;
}

/**
 * 作者がライブを始められる作品か。保存済みで凍結していない作品のうち、
 *
 * - **公開作品** — 外へのライブ (サーバ側の `canBroadcast` と同じ条件)
 * - **スタジオに結び付いた限定公開の作品** — スタジオの所属者にだけ見せるライブ
 *   (#858 / ADR 0131。サーバ側の `canStudioBroadcast` と結び付きの確認)
 *
 * 結び付いていない限定公開の作品は始められない。URL の推測困難性が唯一の防御なので
 * (ADR 0011)、ライブの入口になる一覧へ出さない。
 */
export function canStartLive(state: BroadcastState): boolean {
  if (presenceTarget(state) === null) return false;
  return (
    state.visibility === "public" ||
    (state.visibility === "unlisted" && state.studioTied)
  );
}

/**
 * 今の公開範囲で始めるライブの向き (#858)。公開作品は外へのライブ、限定公開はスタジオの
 * 所属者にだけ見せるライブ。
 */
export function liveScopeOf(
  state: Pick<BroadcastState, "visibility">
): LiveScope {
  return state.visibility === "public" ? "public" : "studio";
}

/**
 * 帯の印・タブのアイコン・「共有」の顔に出す、ライブの状態。
 *
 * 在席の接続の状態 (`presence`) と、作者がライブを選んでいるか (`wanted`)、サーバが
 * ライブ中と答えたか (`onAir`) から決める。**ライブを選んでいなければ、繋がっていても
 * 「off」** — 在席は作者に見せる状態ではない。選んでいて繋がったがまだ答えが無い間は
 * 「connecting」。
 */
export function liveView(
  presence: AuthorPresenceState,
  wanted: boolean,
  onAir: boolean,
  auto = false
): AuthorPresenceState {
  // ライブを選んでいなくても、コレクションの「作業中を見せ合う」で所属者に見えている間 (#859) は
  // ライブ中として見せる — 作者に知られないまま見えている状態を作らない (ADR 0131 決定 11)。
  if (!wanted)
    return auto && onAir && presence === "connected" ? "connected" : "off";
  if (presence === "connected") return onAir ? "connected" : "connecting";
  return presence;
}

/**
 * ライブの選択をタブに覚える鍵 (#691)。再読み込み・bfcache の復帰で選び直させない。
 * `sessionStorage` なのでタブを閉じれば忘れる — 次に開いたときにライブが勝手に始まらない。
 */
export function liveWishKey(sketchId: string): string {
  return `p5stage:live:${sketchId}`;
}

/**
 * タブに覚えたライブの選択を、選んだときの向きで読む (#858)。選んでいなければ null。
 * 使えない環境 (プライベートブラウズの一部) でも null。
 *
 * 向きを覚えるのは、選んだ後に公開範囲を変えたときに選択ごと取り消すため — 限定公開で
 * スタジオに見せていた回を、公開へ変えた途端に外へのライブへ持ち越さない。`"1"` はこの
 * 欄ができる前の値で、公開作品の外へのライブとして読む。
 */
export function readLiveWish(sketchId: string): LiveScope | null {
  try {
    const value = window.sessionStorage.getItem(liveWishKey(sketchId));
    if (value === "1") return "public";
    if (value === "studio") return "studio";
    return null;
  } catch {
    return null;
  }
}

/** ライブの選択を向きと一緒にタブに覚える (null なら消す)。書けなくても黙る。 */
export function writeLiveWish(sketchId: string, scope: LiveScope | null): void {
  try {
    if (scope === null) window.sessionStorage.removeItem(liveWishKey(sketchId));
    else
      window.sessionStorage.setItem(
        liveWishKey(sketchId),
        scope === "public" ? "1" : "studio"
      );
  } catch {
    // 覚えられないだけで、今のタブのライブは続く。
  }
}

/**
 * 自動で見せる回を止めたことをタブに覚える鍵 (#859)。`sessionStorage` なのでタブを閉じれば
 * 忘れる — 止めるのは「この回」だけ (ライブの選択 `liveWishKey` と同じ作法)。
 */
export function studioShareOffKey(sketchId: string): string {
  return `p5stage:studio-share-off:${sketchId}`;
}

/** タブに覚えた「この回はスタジオに見せない」を読む。使えない環境では false。 */
export function readStudioShareOff(sketchId: string): boolean {
  try {
    return window.sessionStorage.getItem(studioShareOffKey(sketchId)) === "1";
  } catch {
    return false;
  }
}

/** 「この回はスタジオに見せない」をタブに覚える (false なら消す)。書けなくても黙る。 */
export function writeStudioShareOff(sketchId: string, off: boolean): void {
  try {
    if (off) window.sessionStorage.setItem(studioShareOffKey(sketchId), "1");
    else window.sessionStorage.removeItem(studioShareOffKey(sketchId));
  } catch {
    // 覚えられないだけで、今の接続では止めている。
  }
}

/** 作業中の画像を止めたことをタブに覚える鍵 (#919)。`studioShareOffKey` と同じく「この回」だけ。 */
export function liveFrameOffKey(sketchId: string): string {
  return `p5stage:live-frame-off:${sketchId}`;
}

/** タブに覚えた「作業中の画像を撮らない」を読む。使えない環境では false。 */
export function readLiveFrameOff(sketchId: string): boolean {
  try {
    return window.sessionStorage.getItem(liveFrameOffKey(sketchId)) === "1";
  } catch {
    return false;
  }
}

/** 「作業中の画像を撮らない」をタブに覚える (false なら消す)。書けなくても黙る。 */
export function writeLiveFrameOff(sketchId: string, off: boolean): void {
  try {
    if (off) window.sessionStorage.setItem(liveFrameOffKey(sketchId), "1");
    else window.sessionStorage.removeItem(liveFrameOffKey(sketchId));
  } catch {
    // 覚えられないだけで、今の接続では止めている。
  }
}

/**
 * 作者として繋ぐ URL。ページと同じオリジンの ws / wss にする。「この回はスタジオに見せない」を
 * 選んでいれば載せる (#859) — 繋いだ直後の突き合わせから止まっているように。「作業中の画像を
 * 撮らない」(#919) も同じ。
 */
export function authorLiveUrl(
  origin: string,
  sketchId: string,
  studioShareOff = false,
  liveFrameOff = false
): string {
  const url = new URL(
    `/api/sketches/${encodeURIComponent(sketchId)}/live/author`,
    origin
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (studioShareOff) url.searchParams.set("studioShare", "off");
  if (liveFrameOff) url.searchParams.set("liveFrame", "off");
  return url.href;
}

export interface AuthorPresenceOptions {
  /**
   * 生存確認を送る間隔。サーバはこの 3 回ぶん途絶えた接続を失効させるので
   * (`presenceTiming`)、**サーバと同じ設定から導いた値**を渡すこと。
   */
  readonly pingIntervalMs: number;
  onState?(state: AuthorPresenceState): void;
  /**
   * サーバがいまライブ中と答えたか (#691)。繋がっている間、突き合わせのたびに届く。
   * **繋がっていない間は false。**
   */
  onLive?(live: boolean, studio: boolean, auto: boolean): void;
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
  /**
   * 公開の段階がライブを許しているか (#1182)。外へのライブと、スタジオの所属者に見せることを
   * 別に渡す。サーバは許していないときにだけ送るので、**繋ぎ始めるたびに両方 true から始まる**。
   */
  onRelease?(live: boolean, studio: boolean): void;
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
  /** 作者がライブを選んでいるか (#691)。作品が変わると選んでいない状態へ戻る。 */
  #live = false;
  /** 選んだライブの向き (#858)。 */
  #scope: LiveScope = "public";
  /** このタブで「この回はスタジオに見せない」を選んでいるか (#859)。 */
  #studioShareOff = false;
  /** このタブで「作業中の画像を撮らない」を選んでいるか (#919)。 */
  #liveFrameOff = false;
  /** 作者本人の Cast が、この作品を映しているか (#873)。 */
  #followed = false;
  readonly #tellVisibility = () => {
    if (this.#followed && this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(editorNotice(document.hidden));
    }
  };

  constructor(options: AuthorPresenceOptions) {
    this.#options = options;
    document.addEventListener("visibilitychange", this.#tellVisibility);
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
    // ライブの選択はその作品のもの。別の作品へ移ったら持ち越さない。
    this.#live = false;

    if (sketchId === null) {
      this.#emit("off");
      return;
    }
    this.#connect(sketchId);
  }

  /**
   * ライブを始める / 終える (#691 / ADR 0108)。今の作品について選ぶ。
   *
   * 繋がっていればすぐ送り、繋がっていなければ繋がった時点で送る (繋ぎ直しのたびに
   * 送り直す — サーバは接続ごとに覚えるので、新しい接続は選んでいない状態から始まる)。
   */
  setLive(on: boolean, scope: LiveScope = "public"): void {
    // 同じ値は送らない。呼び出し側は保存の着地のたびに今の選択を渡してくるので、
    // 送るたびに Durable Object を起こさない。
    if (on === this.#live && (!on || scope === this.#scope)) return;
    this.#live = on;
    this.#scope = scope;
    const socket = this.#socket;
    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send(liveRequest(on, scope));
    }
  }

  /**
   * 「この回はスタジオに見せない」を選ぶ / 戻す (#859)。繋がっていればすぐ送り、繋ぎ直すときは
   * 宛先に載せる (`authorLiveUrl`)。
   */
  setStudioShareOff(off: boolean): void {
    if (off === this.#studioShareOff) return;
    this.#studioShareOff = off;
    const socket = this.#socket;
    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send(studioShareRequest(off));
    }
  }

  /** 「作業中の画像を撮らない」を選ぶ / 戻す (#919)。送り方は `setStudioShareOff` と同じ。 */
  setLiveFrameOff(off: boolean): void {
    if (off === this.#liveFrameOff) return;
    this.#liveFrameOff = off;
    const socket = this.#socket;
    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send(liveFrameRequest(off));
    }
  }

  /** ページを離れる。 */
  dispose(): void {
    document.removeEventListener("visibilitychange", this.#tellVisibility);
    this.setTarget(null);
  }

  #connect(sketchId: string): void {
    this.#options.onRelease?.(true, true);
    this.#emit("connecting");

    const offAtConnect = this.#studioShareOff;
    const frameOffAtConnect = this.#liveFrameOff;
    const socket = new WebSocket(
      authorLiveUrl(
        window.location.origin,
        sketchId,
        offAtConnect,
        frameOffAtConnect
      )
    );
    this.#socket = socket;

    socket.addEventListener("open", () => {
      // 切り替えた後に開いた古い接続。もう持ち主がいない。
      if (this.#socket !== socket) return;
      this.#attempt = 0;
      // 選んでいれば送る。選んでいない接続はライブにならない (サーバの既定) ので、
      // 送らなくてよい。
      if (this.#live) socket.send(liveRequest(true, this.#scope));
      // 繋いでいる間に「この回はスタジオに見せない」を選び直していたら送る (#859)。
      if (this.#studioShareOff !== offAtConnect) {
        socket.send(studioShareRequest(this.#studioShareOff));
      }
      if (this.#liveFrameOff !== frameOffAtConnect) {
        socket.send(liveFrameRequest(this.#liveFrameOff));
      }
      this.#emit("connected");
      this.#startPing(socket);
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.#socket !== socket) return;
      const message = parseLiveMessage(event.data);
      // 生存確認の応答・版の知らせ・壊れた値は捨てる。
      if (message?.type === "broadcast") {
        this.#options.onLive?.(message.live, message.studio, message.auto);
        this.#options.onViewers?.(message.live ? message.viewers : null);
      } else if (message?.type === "reactions") {
        this.#options.onReactionsSetting?.(message.accepting);
      } else if (message?.type === "release") {
        this.#options.onRelease?.(message.live, message.studio);
      } else if (message?.type === "reaction") {
        this.#options.onReaction?.(message);
      } else if (message?.type === "follow") {
        this.#followed = message.on;
        this.#tellVisibility();
      }
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      if (this.#socket !== socket) return;
      this.#clearTimers();
      this.#socket = null;

      // 在席できない作品・混雑。繋ぎ直しても同じなので、作品が変わるまで待つ。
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
   * 生存確認。**これが途絶えると、サーバは回線が切れたとみなして在席 (とライブ) を終える。**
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
    if (state !== "connected") {
      this.#followed = false;
      this.#options.onLive?.(false, false, false);
      this.#options.onViewers?.(null);
    }
    this.#options.onState?.(state);
  }
}
