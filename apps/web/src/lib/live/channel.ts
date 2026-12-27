/**
 * 作品 1 件ぶんの同期チャネル (Phase 4-2 / ADR 0017)。
 *
 * 作者が版を進めたことを、その作品を開いている閲覧者へ配る中継器。
 * 粒度は作品 1 件 = DO 1 つ (`idFromName(sketchId)`)。
 *
 * ## 状態を持たない
 *
 * Hibernation WebSocket API を使うと、接続を保ったまま DO をメモリから追い出せる
 * (= 繋いでいる時間が課金されない)。**その代わり hibernate から戻ると
 * constructor が再実行され、インスタンス変数は消えている。**
 *
 * だからここには「購読者の集合」も「最後に流した版」も持たせない。
 *
 * - 購読者は `ctx.getWebSockets()` が hibernate をまたいで返す
 * - 再接続の間に進んだ版は、**クライアントが繋ぎ直した直後に現在の版を 1 回引いて**
 *   埋める (`/api/sketches/:id/head`)。DO に覚えさせるより、既に真実を持っている
 *   D1 に聞く方が確かで、hibernate の制約とも噛み合う
 *
 * `ctx.storage` に値は置かない。SQLite backend を宣言しているのは、Workers Free plan の
 * Durable Objects が SQLite backend のものに限られるため (ADR 0017)。
 *
 * ## 作者の在席 (#205 / ADR 0037)
 *
 * 作者のエディタも Hibernation WebSocket で繋ぐ (在席)。繋ぐのは作者が作品をエディタで
 * 開いている間で、公開範囲を問わない。**ライブは在席の上で作者が「ライブを始める」を
 * 選んでいる間** (#691 / ADR 0108 が ADR 0037 決定 1 の自動開始を覆した)。選択は作者の
 * 接続 (タブ) ごとに送られてきて (`liveRequest`)、接続の覚え書きに持つ。ライブの
 * 始まりと終わりだけを D1 (`sketches.live_since`) へ書き戻す (一覧は D1 を引くだけで、
 * DO を起こさない)。
 *
 * 在席も「状態を持たない」の内側で扱う。
 *
 * - 誰が作者か・ライブを選んでいるかは接続のタグ (`AUTHOR_TAG`) と覚え書きが持つ。
 *   hibernate をまたいで残る
 * - 今ライブ中かは D1 が持つ。ここは**ライブを選んでいる作者がいるか**と D1 を突き合わせるだけ
 *   (`#reconcileOnce`)。どこから呼んでも今の状態だけで答えが決まるので、
 *   書き込みに失敗しても、デプロイで DO が入れ替わっても、次の突き合わせで直る
 * - 回線が切れた接続は、こちらからは繋がったままに見える。**作者がいる間だけ**
 *   alarm を回し、生存確認の最終時刻が古い接続を失効させる。alarm は DO の
 *   ストレージに残るので、DO が入れ替わっても鳴る
 *
 * ## 閲覧者数 (#205 第 4 段 / ADR 0037 の追記)
 *
 * ライブ中は、閲覧者の接続の数を**作品ページとエディタへ即時に**配る
 * (`#announceViewers`)。数も `getWebSockets()` が持っているのでどこにも保存しない。
 * D1 には書かない — 一覧のカード・トップの棚には数を出さない (ADR 0033 の決定 6)。
 *
 * ## リアクション (#206 / ADR 0039)
 *
 * **閲覧者から受け取るものができた** (ADR 0017 の決定 2 の「閲覧者から何も受け取らない」
 * が変わった)。受け取るのはリアクションの種類だけで、ライブ中かつ作者が受け付けを
 * オンにしている間、作者と全閲覧者へ送り主の名前を付けて配る。どこにも保存しない。
 *
 * - 送り主は Worker が接続を開くときにセッションから確かめ、宛先に書いてくる
 *   (`readViewerSender`)。接続の覚え書きに持つので hibernate をまたいで残る
 * - 受け付けの設定 (作品ごと) は作者の接続の覚え書きに持つ。突き合わせのたびに D1 の
 *   値で書き直す (`#applyLiveReactions`)
 * - 頻度の制限 (利用者ごとの間隔・作品全体の上限・違反の数) は**メモリにだけ持つ**。
 *   hibernate で消えてよい — DO が hibernate するのは誰も何も送らない時間がしばらく
 *   続いた後で、その頃には窓 (1 秒・10 秒) はほぼ閉じている。消えて起きるのは制限が
 *   一時的に緩むことだけ (誰が送れるか・受け付けているかは覚え書きにあって消えない)
 *
 * ## 作業中だけの画像 (#919 / ADR 0144)
 *
 * 作業中の作品の画像 (R2 に 1 作品 1 つ) を書くのも消すのもここ。作者が止めているかは接続の
 * 覚え書きにあり、作業が終わったことを最初に知るのもここなので、**順番に 1 つずつ**処理すれば
 * 「止めた後に、行き違いで届いた画像が残る」が起きない (`#inFrameOrder`)。画像そのものは
 * `ctx.storage` にもメモリにも持たない。
 *
 * ## 公開の段階 (#1182 / ADR 1135 決定 4)
 *
 * 入口 (API) の判定だけでは足りない。hibernate 中の接続はデプロイを越えて残るので、段階を戻した
 * 版が反映されても、繋がったままの作者は繋ぎ直さずに配信を続けられる。そこで作者の接続に許可を
 * 持たせ、ここでも判定し直す (`#recheckRelease`)。
 *
 * - **反映されただけでは切らない。** 続いている回は、作者の次の操作 (保存・メッセージ) で終わる
 * - まだ始まっていない回は、時間で起きた突き合わせからも始めさせない
 * - 作者の在席は段階によらず続ける。編集の回の区切りがこれに頼っている
 *
 * ## 手元の同期 (#1422 / ADR 0119 決定 7)
 *
 * 作者本人の Cast の窓の接続は、閲覧者にも作者にも数えない (`own-window.ts`)。届くのは版の
 * 知らせ (保存のたびに必ず届く) と、作者のエディタのタブがどれも隠れたかの知らせ (#873)。
 */

import { DurableObject } from "cloudflare:workers";

import type { LiveFrameMeta } from "./live-frame";
import { deleteLiveFrame, putLiveFrame } from "./live-frame-store";
import {
  LIVE_BUSY_CODE,
  LIVE_ENDED_CODE,
  LIVE_PING,
  LIVE_PONG,
  LIVE_REACTION_ABUSE_CODE,
  LIVE_STALE_CODE,
  LIVE_UNAVAILABLE_REASON,
  broadcastNotice,
  editorNotice,
  followNotice,
  parseEditorNotice,
  parseLiveFrameRequest,
  parseLiveRequest,
  parseStudioShareRequest,
  reactionNotice,
  reactionsNotice,
  releaseNotice,
  revisionNotice,
} from "./message";
import {
  MAX_OWN_WINDOWS,
  OWN_WINDOW_TAG,
  isOwnWindowRequest,
} from "./own-window";
import { judgedHere, liveAccessOf } from "./release";
import { wakeGistSync } from "../sketches/gist-sync-queue";
import { sealEdit, sealEditIfIdle } from "../sketches/seal";

import {
  AUTHOR_TAG,
  MAX_AUTHOR_CONNECTIONS,
  MAX_SUBSCRIBERS,
  acceptsLiveFrames,
  editSealIdleMs,
  isAuthorChannelRequest,
  lastSeenAt,
  presenceTiming,
  readAuthorAttachment,
  readAuthorReleaseFrom,
  readConnectedAt,
  readLiveFrameOffFrom,
  readLiveReactions,
  readMayStudioLive,
  readOnAir,
  readStudioAuto,
  readStudioOnAir,
  readStudioShareOff,
  readStudioShareOffFrom,
  readWantsLiveFor,
  splitAuthors,
  type AuthorAttachment,
  type AuthorRelease,
  type PresenceTiming,
} from "./presence";
import { currentRevisionOf, syncLiveSince } from "./presence-store";
import { seesStudioLive } from "../studios/live-tie";
import {
  REACTION_INTERVAL_MS,
  decideReaction,
  parseReactionRequest,
  readSenderAttachment,
  readTieAttachment,
  readViewerSender,
  readViewerTie,
  recordStrike,
  type ChannelWindow,
  type StrikeWindow,
  type ViewerAttachment,
} from "./reactions";

/**
 * 在席まわりの時間 (ADR 0037)。
 *
 * 型を通さずに読むのは、`LIVE_PRESENCE_PING_SECONDS` が **E2E のためだけの上書き**で
 * `wrangler.jsonc` に無く、`wrangler types` の生成物に現れないため。
 */
function presenceTimingFrom(env: Env): PresenceTiming {
  const values = env as unknown as Record<string, string | undefined>;
  return presenceTiming(values.LIVE_PRESENCE_PING_SECONDS);
}

/**
 * 編集の回を区切る、保存の無い時間 (#679 / ADR 0108)。型を通さずに読む理由は
 * `presenceTimingFrom` と同じ (`EDIT_SEAL_IDLE_SECONDS` は E2E のためだけの上書き)。
 */
function editSealIdleMsFrom(env: Env): number {
  const values = env as unknown as Record<string, string | undefined>;
  return editSealIdleMs(values.EDIT_SEAL_IDLE_SECONDS);
}

/**
 * `readyState` の「開いている」。
 *
 * 数で持つのは、定数の名前が実行環境で違うため (標準は `WebSocket.OPEN`、Workers の
 * ランタイムは `WebSocket.READY_STATE_OPEN`)。値は仕様が決めていて、どちらも 1。
 */
const SOCKET_OPEN = 1;

/** 閉じる。もう閉じている・閉じかけている接続に当たっても、他の処理を止めない。 */
function closeQuietly(socket: WebSocket, code?: number, reason?: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // この接続はもう使えない。次の呼び出しでは一覧に現れない。
  }
}

export class SketchChannel extends DurableObject<Env> {
  /**
   * 走っている突き合わせ。**記憶ではなく、走っている間だけの順番待ち**で、
   * hibernate で消えてよい (消えるときに走っている処理は無い)。
   */
  #reconciling: Promise<void> | null = null;
  /** 突き合わせの最中に、作者の出入りがもう一度あった。終わったらやり直す。 */
  #reconcileAgain = false;
  /**
   * 閉じる処理の最中の接続 (作者・閲覧者)。`webSocketClose` の中では、閉じた当の
   * 接続がまだ `getWebSockets()` に残っていることがあるので、数えないよう覚えておく。
   */
  readonly #leaving = new WeakSet<WebSocket>();
  /**
   * リアクションの頻度の制限 (#206 / ADR 0039)。**記憶ではなく短い窓**で、hibernate で
   * 消えてよい (上の「リアクション」)。利用者ごとの最後に通した時刻・接続ごとの違反の
   * 窓・作品全体の配った数の窓。
   */
  readonly #lastReactionAt = new Map<number, number>();
  readonly #strikes = new WeakMap<WebSocket, StrikeWindow>();
  #reactionWindow: ChannelWindow | null = null;
  /**
   * 作業中だけの画像 (#919) の書き込みと削除の順番待ち。`#reconciling` と同じく、走っている間
   * だけのもので、hibernate で消えてよい。
   */
  #frameWork: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // 生存確認は DO を起こさずに返す。**hibernate 中でも応答が返る**ので、
    // ここを通す限り ping は duration を消費しない (ADR 0017)。
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG)
    );
  }

  /**
   * ヘルスチェック用 (#319 / ADR 0050)。Durable Object に届くことだけを確かめる。
   * 状態に触れず、どの作品のチャンネルとも名前を共有しない専用の個体で呼ばれる。
   */
  ping(): string {
    return "pong";
  }

  /** 作者本人の Cast の窓を受けられるか (`knowsOwnWindows`)。 */
  acceptsOwnWindows(): boolean {
    return true;
  }

  /**
   * 購読をつなぐ。上限を超えていたら、つないだ直後に理由を付けて閉じる。
   *
   * 101 を返さずに 503 で断つ形にしないのは、**ブラウザからは upgrade の
   * ステータスが読めない**ため。それだと混雑と障害を区別できず、クライアントは
   * 再接続を投げ続ける (それ自体が要求数を食う)。close code なら読める。
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response(null, { status: 426 });
    }

    // 添字で取り出す。`Object.values` だと要素が `WebSocket | undefined` になり、
    // 2 本あることが型から落ちる。
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // 作者かどうかは Worker が決めて宛先に書いてくる (所有者の確認もあちら)。
    // 外から来た値では決めない (`AUTHOR_CHANNEL_URL` のコメント)。
    if (isAuthorChannelRequest(request.url)) {
      await this.#acceptAuthor(
        server,
        readStudioShareOffFrom(request.url),
        readLiveFrameOffFrom(request.url),
        readAuthorReleaseFrom(request.url)
      );
      return new Response(null, { status: 101, webSocket: client });
    }

    if (isOwnWindowRequest(request.url)) {
      await this.#acceptOwnWindow(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // `accept()` (標準 API) ではなくこちら。標準 API の WebSocket を持つ DO は
    // hibernate できなくなり、接続時間がそのまま課金される。
    this.ctx.acceptWebSocket(server);
    // 送り主 (#206)。Worker がセッションから確かめて宛先に書いてきた値だけを信じる
    // (`readViewerSender`)。未ログイン・作者本人・ライブにできない作品なら null。
    const tie = readViewerTie(request.url);
    const attachment: ViewerAttachment = {
      sender: readViewerSender(request.url),
      member: tie.tied,
      shared: tie.shared,
    };
    server.serializeAttachment(attachment);

    if (this.#openViewers().length > MAX_SUBSCRIBERS) {
      // 閉じかけになるので、この後の数 (`#openViewers`) には入らない。
      server.close(LIVE_BUSY_CODE, "busy");
    } else if (this.#onAir()) {
      // ライブ中。繋いだ本人には今の姿を、ほかの全員 (作者を含む) には増えた数を渡す
      // (#205 第 4 段)。D1 は引かない — ライブ中かは突き合わせが作者の接続の覚え書きに
      // 書いている (`onAir`)。
      this.#announceViewers();
      // リアクションを受け付けているかは繋いだ本人にだけ (#206)。ほかの人の姿は
      // 変わっていない。
      this.#sendQuietly(server, this.#reactionsNoticeFor(server));
    } else if (this.#studioOnAir() && seesStudioLive(tie, this.#studioAuto())) {
      // スタジオの所属者にだけ見せるライブ中 (#858 / ADR 0131)。所属を確かめた閲覧者にだけ
      // ライブ中と数を渡す。自動で立った回 (#859) は見せ合うコレクションで結び付いた閲覧者
      // だけ。ほかの閲覧者には下の「ライブ中ではない」を渡す。
      this.#announceStudioViewers();
    } else {
      // 今ライブ中ではないことを最初に 1 回渡す (#205)。作品ページの HTML は共有
      // キャッシュから来て最大 60 秒古い。ライブでない作品では数を誰にも配らない。
      // リアクションの知らせは送らない — 閲覧側は受け付けていない状態から始まる。
      this.#sendQuietly(server, broadcastNotice(false));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * 作者の接続をつなぐ (ADR 0037)。
   *
   * 繋いだ時刻を接続に持たせる。**まだ一度も生存確認を送っていない接続**には
   * 自動応答の時刻が無く、これが無いと失効の起点が決まらない。
   *
   * 突き合わせを待ってから返す。在席できない作品だった場合に、**101 の直後の
   * close code で断る** (閲覧者の混雑と同じ作法) ため。
   */
  async #acceptAuthor(
    server: WebSocket,
    studioShareOff: boolean,
    liveFrameOff: boolean,
    release: AuthorRelease | null
  ): Promise<void> {
    this.ctx.acceptWebSocket(server, [AUTHOR_TAG]);
    // 「この回はスタジオに見せない」を選んだタブなら、最初の突き合わせの前から止めておく (#859)。
    const attachment: AuthorAttachment = {
      connectedAt: Date.now(),
      studioShareOff,
      liveFrameOff,
      ...(release ?? { mayLive: false, mayStudioLive: false }),
    };
    server.serializeAttachment(attachment);

    if (this.#openAuthors().length > MAX_AUTHOR_CONNECTIONS) {
      // 既に繋いでいる分でライブは続いている。増えた 1 本だけを断る。
      server.close(LIVE_BUSY_CODE, "busy");
      return;
    }
    if (this.#ownWindows().length > 0) {
      this.#sendQuietly(server, followNotice(true));
      this.#tellOwnWindows();
    }
    await this.#reconcile();
  }

  /** 作者本人の Cast の窓の接続。 */
  #ownWindows(): WebSocket[] {
    return this.ctx
      .getWebSockets(OWN_WINDOW_TAG)
      .filter((s) => this.#isOpen(s));
  }

  /**
   * 作者のエディタのタブがどれも隠れているかを、Cast の窓へ送る (#873)。エディタを開いていなければ、
   * 隠れているとは言わない。
   */
  #tellOwnWindows(): void {
    const authors = this.#openAuthors();
    const hidden =
      authors.length > 0 &&
      authors.every(
        (s) => readAuthorAttachment(s.deserializeAttachment())?.hidden === true
      );
    for (const socket of this.#ownWindows()) {
      this.#sendQuietly(socket, editorNotice(hidden));
    }
  }

  /** Cast の窓が映しているかを、作者のエディタへ知らせる (#873)。 */
  #tellEditors(): void {
    const on = this.#ownWindows().length > 0;
    for (const socket of this.#openAuthors()) {
      this.#sendQuietly(socket, followNotice(on));
    }
  }

  /**
   * 作者本人の Cast の窓をつなぐ (#1422)。今の版を最初に 1 回渡すので、切れていた間の保存にも
   * これで追いつく。つないでから読むので、読んでいる間の保存も取りこぼさない。
   */
  async #acceptOwnWindow(server: WebSocket): Promise<void> {
    this.ctx.acceptWebSocket(server, [OWN_WINDOW_TAG]);
    if (this.#ownWindows().length > MAX_OWN_WINDOWS) {
      server.close(LIVE_BUSY_CODE, "busy");
      return;
    }
    this.#tellOwnWindows();
    this.#tellEditors();
    const sketchId = this.ctx.id.name;
    if (sketchId === undefined) return;
    const revision = await currentRevisionOf(this.env.DB, sketchId);
    if (revision !== null) this.#sendQuietly(server, revisionNotice(revision));
  }

  /**
   * 版が進んだことを配る。
   *
   * 送信 (outgoing) メッセージに課金は無いので、購読者が何人いても費用は
   * 「この呼び出しの実行時間」だけ (ADR 0017)。
   *
   * 個々の送信は失敗しても無視する。**閉じかけの接続が 1 つあるだけで、
   * 他の閲覧者への配信を落とすわけにはいかない**。落ちた接続は
   * `webSocketClose` / `webSocketError` の後に一覧から消える。
   *
   * 作者の接続にも同じものが流れる (受け取る側が捨てる)。分けて送る理由が無い。
   *
   * `sealed` はその版を作者以外にも見せてよいか (#679 / ADR 0108)。編集の回の途中の版
   * (エディタの保存) は、**ライブ中だけ**閲覧者へ流す — ライブは作者が作業中を見せると
   * 選んだ状態。ライブでなければ作者の接続にだけ流し、閲覧者には区切りが付いたときに
   * 顔の版を流す (`#sealAndAnnounce`)。
   *
   * 作者本人の Cast の窓には、どの場合も流す (#1422)。
   *
   * 保存は作者の操作なので、**配る相手を決める前に**公開の段階を判定し直す (#1182)。戻っていれば
   * この版は作者にだけ届き、続いていた回は終わる。
   */
  async publish(revision: string, sealed = true): Promise<void> {
    const narrowed = this.#recheckRelease(true);
    const notice = revisionNotice(revision);
    // スタジオのライブ中 (#858 / ADR 0131) は、作者と所属を確かめた閲覧者にだけ流す。
    const sockets =
      sealed || this.#onAir()
        ? this.ctx.getWebSockets()
        : [
            ...this.#openAuthors(),
            ...(this.#studioOnAir() ? this.#openMembers() : []),
            ...this.ctx.getWebSockets(OWN_WINDOW_TAG),
          ];
    for (const socket of sockets) {
      try {
        socket.send(notice);
      } catch {
        // この接続はもう使えない。次の呼び出しでは一覧に現れない。
      }
    }
    if (narrowed) await this.#reconcile();
    // 作者が離れた後に届いた、編集の回の途中の版 (離れる間際に送った分 — #913)。区切りは作者の接続が
    // 切れたときに済んでいるので、起きて区切り直す。繋ぎ直してくる分の間を置く。
    if (!sealed && this.#openAuthors().length === 0) {
      await this.#armAlarm(Date.now() + presenceTimingFrom(this.env).sweepMs);
    }
  }

  /**
   * 作者の接続が持つ「始めてよいか」を、今の公開の段階で狭める (#1182)。狭まったら true —
   * 呼ぶ側が突き合わせて D1 と閲覧者へ反映する。
   *
   * `operated` は作者の操作で来たか。操作でなければ (時間で起きた・ほかの接続の出入り)、続いている
   * 回の許可は触らない。操作なら、続いている回も「ライブ中」の印ごと下ろす — D1 へ書き終わるのを
   * 待たずに、直後の配信から止めるため。
   */
  #recheckRelease(operated: boolean): boolean {
    const onAir = this.#onAir();
    const studioOnAir = this.#studioOnAir();
    let narrowed = false;
    for (const socket of this.#openAuthors()) {
      const author = readAuthorAttachment(socket.deserializeAttachment());
      // 利用者を持たない古い接続は判定できない。次に繋ぎ直したときから判定する。
      if (author?.userId === undefined) continue;
      // Beta から来た接続は、この Worker (本番) の段階では判定し直さない (ADR 1214)。
      if (!judgedHere(author.environment)) continue;
      const access = liveAccessOf(author.userId);
      const mayLive =
        author.mayLive === true && ((onAir && !operated) || access.broadcast);
      const mayStudioLive =
        author.mayStudioLive === true &&
        ((studioOnAir && !operated) || access.studioBroadcast);
      if (
        mayLive !== author.mayLive ||
        mayStudioLive !== author.mayStudioLive
      ) {
        narrowed = true;
      }
      this.#writeAuthor(socket, {
        mayLive,
        mayStudioLive,
        ...(mayLive ? {} : { onAir: false }),
        ...(mayStudioLive ? {} : { studioOnAir: false }),
      });
    }
    return narrowed;
  }

  /**
   * 作者がいるかと D1 のフラグを突き合わせる (ADR 0037)。
   *
   * 外から呼ぶのは Cron の取り残しの掃除 (`lib/live/sweep.ts`) だけ。フラグが立っている
   * のに alarm が失われていた場合に取り残しを回収する、最後の手段。
   */
  async reconcile(): Promise<void> {
    await this.#reconcile();
  }

  /**
   * 作者がリアクションの受け付けを切り替えた (#206 / ADR 0039)。呼ぶのは切り替えの
   * API (`/api/sketches/:id/live/reactions`) で、D1 は書き終えている。
   *
   * 値を引数で受け取らず、**突き合わせで D1 から読み直す**。突き合わせは 1 本ずつ
   * 走るので、走っている最中の突き合わせ (切り替える前の値を読んだもの) が後から
   * 古い値を書き戻すことが無い — 最中に来た分は終わってからもう一度読み直す。
   */
  async refreshReactions(): Promise<void> {
    await this.#reconcile();
  }

  /**
   * 作業中だけの画像を置く (#919 / ADR 0144)。呼ぶのは受け口の API で、所有者・作業の回・版・
   * 形式は確かめ終えている。ここで見るのは、**今この瞬間に**作者が見せているか
   * (`acceptsLiveFrames`)。置かなかったら false。
   *
   * 書いた後に終わった・止めた場合は、後ろに並んだ削除が消す。
   */
  async putLiveFrame(
    bytes: Uint8Array<ArrayBuffer>,
    meta: LiveFrameMeta
  ): Promise<boolean> {
    const sketchId = this.ctx.id.name;
    if (sketchId === undefined) return false;
    return this.#inFrameOrder(async () => {
      if (!this.#acceptsFrames()) return false;
      await putLiveFrame(this.env.CONTENT, sketchId, bytes, meta);
      return true;
    });
  }

  #acceptsFrames(): boolean {
    return acceptsLiveFrames(
      this.#openAuthors().map(
        (socket) => socket.deserializeAttachment() as unknown
      )
    );
  }

  /** 画像の書き込みと削除を 1 つずつ走らせる。前の仕事の失敗は後ろに波及させない。 */
  #inFrameOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#frameWork.then(work);
    this.#frameWork = result.catch(() => undefined);
    return result;
  }

  /**
   * 画像を見せてよい状態でなければ、置いてある 1 枚を消す。済んだ (消した・見せてよい) なら
   * true、消せなかったら false — 呼ぶ側が起き直す。
   */
  #dropFrameUnlessAccepted(): Promise<boolean> {
    return this.#inFrameOrder(async () => {
      const sketchId = this.ctx.id.name;
      if (sketchId === undefined || this.#acceptsFrames()) return true;
      try {
        await deleteLiveFrame(this.env.CONTENT, sketchId);
        return true;
      } catch (error) {
        console.error("作業中の画像を消せませんでした", sketchId, error);
        return false;
      }
    });
  }

  /**
   * 作者がいる間だけ鳴る (ADR 0037)。回線が切れたまま残った接続を失効させる。
   *
   * 投げない限り、鳴らし直すかどうかは突き合わせが決める。投げた場合 (ストレージの
   * 不調) はランタイムが間を空けて鳴らし直す。
   */
  override async alarm(): Promise<void> {
    await this.#reconcile();
  }

  /**
   * 閲覧者・作者から来たメッセージ。**受け取るのはリアクションだけ** (#206 / ADR 0039)。
   *
   * 生存確認は `setWebSocketAutoResponse` が応えるのでここへは来ない。リアクションとして
   * 読めないものは想定外で、受信は課金対象 (20:1) なので閉じる (ADR 0017 のまま)。
   *
   * 読めたリアクションは `decideReaction` が通すか決める。捨てるときは黙って捨て
   * (送った側に何も返さない)、送り手の落ち度で捨てた分が短い間に溜まった接続は
   * `LIVE_REACTION_ABUSE_CODE` で閉じる。
   */
  override async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    // 作者のエディタが送る「ライブを始める / 終える」(#691 / ADR 0108)。作者のタグを
    // 持つ接続から来たものだけを読む — 閲覧者は作者を名乗れない (タグは Worker が
    // 所有者を確かめた接続にだけ付く)。
    if (this.ctx.getTags(socket).includes(AUTHOR_TAG)) {
      // タブの表示の様子 (#873)。作者の操作ではないので、公開の段階は判定し直さない。
      const hidden = parseEditorNotice(message);
      if (hidden !== null) {
        this.#writeAuthor(socket, { hidden });
        this.#tellOwnWindows();
        return;
      }
      const narrowed = this.#recheckRelease(true);
      const wish = parseLiveRequest(message);
      if (wish !== null) {
        this.#writeAuthor(socket, {
          wantsLive: wish.on,
          liveScope: wish.scope,
        });
        await this.#reconcile();
        return;
      }
      // 「この回はスタジオに見せない / 見せる」(#859 / ADR 0131 決定 10)。
      const shareOff = parseStudioShareRequest(message);
      if (shareOff !== null) {
        this.#writeAuthor(socket, { studioShareOff: shareOff });
        // 画像は突き合わせ (D1 への問い合わせ) を待たずに外す (#919)。
        await this.#dropFrameUnlessAccepted();
        await this.#reconcile();
        return;
      }
      // 「作業中の画像を撮らない / 撮る」(#919 / ADR 0144)。止めたら今の 1 枚をすぐ消す。
      // ライブかどうかは変わらないので突き合わせはしない。消し損ねたら起き直してやり直す。
      const frameOff = parseLiveFrameRequest(message);
      if (frameOff !== null) {
        this.#writeAuthor(socket, { liveFrameOff: frameOff });
        if (!(await this.#dropFrameUnlessAccepted())) {
          await this.#armAlarm(
            Date.now() + presenceTimingFrom(this.env).sweepMs
          );
        }
        if (narrowed) await this.#reconcile();
        return;
      }
    }

    const kind = parseReactionRequest(message);
    if (kind === null) {
      socket.close(LIVE_BUSY_CODE, "unexpected message");
      return;
    }

    // 作者の接続は送り主を持たない (覚え書きの形が違う) ので、送れない側に倒れる。
    const sender = readSenderAttachment(socket.deserializeAttachment());
    // 視聴の段階が戻っていれば、送るのもここまで (#1182)。閲覧者は繋ぎ直さない。
    if (
      sender !== null &&
      judgedHere(sender.environment) &&
      !liveAccessOf(sender.userId).view
    ) {
      closeQuietly(socket, LIVE_BUSY_CODE, LIVE_UNAVAILABLE_REASON);
      return;
    }
    const now = Date.now();
    const decision = decideReaction({
      accepting: this.#reactionsAccepting(),
      sender,
      lastSentAt:
        sender === null ? undefined : this.#lastReactionAt.get(sender.userId),
      channel: this.#reactionWindow,
      now,
    });

    if (decision.kind === "drop") {
      if (!decision.strike) return;
      const { strikes, close } = recordStrike(this.#strikes.get(socket), now);
      this.#strikes.set(socket, strikes);
      if (close) closeQuietly(socket, LIVE_REACTION_ABUSE_CODE, "too many");
      return;
    }

    // 通った。`decideReaction` は送り主がいるときしか通さない。
    if (sender === null) return;
    this.#reactionWindow = decision.channel;
    this.#rememberReaction(sender.userId, now);
    const notice = reactionNotice(kind, sender);
    for (const target of [...this.#openAuthors(), ...this.#openViewers()]) {
      this.#sendQuietly(target, notice);
    }
  }

  /**
   * 利用者が最後に通った時刻を覚える。間隔を過ぎた分は捨てて、大勢が出入りする作品で
   * 表が膨らみ続けないようにする (hibernate すれば表ごと消える)。
   */
  #rememberReaction(userId: number, now: number): void {
    this.#lastReactionAt.set(userId, now);
    if (this.#lastReactionAt.size <= 256) return;
    for (const [id, at] of this.#lastReactionAt) {
      if (now - at >= REACTION_INTERVAL_MS) this.#lastReactionAt.delete(id);
    }
  }

  /**
   * いまリアクションを受け付けているか。**ライブ中** (`#onAir`) で、作者の接続の
   * 覚え書きに受け付けの設定が書かれているとき。
   *
   * 設定は突き合わせが全員の作者の接続に同じ値で書くので、1 本でも立っていれば
   * 受け付けている。繋いだ直後でまだ突き合わせていない作者の接続は値を持たない。
   */
  #reactionsAccepting(): boolean {
    return (
      this.#onAir() &&
      this.#openAuthors().some((socket) =>
        readLiveReactions(socket.deserializeAttachment())
      )
    );
  }

  /**
   * いまライブ中か。突き合わせが D1 の結果を作者の接続の覚え書きに書いている
   * (`onAir`)。作者がいても、ライブを選んでいなければ (#691) ライブではない。
   */
  #onAir(): boolean {
    return this.#openAuthors().some((socket) =>
      readOnAir(socket.deserializeAttachment())
    );
  }

  /**
   * いまスタジオの所属者にだけ見せるライブ中か (#858 / ADR 0131)。`#onAir` と同じく、突き合わせが
   * 作者の接続の覚え書きに書いた値を読む (D1 は引かない)。
   */
  #studioOnAir(): boolean {
    return this.#openAuthors().some((socket) =>
      readStudioOnAir(socket.deserializeAttachment())
    );
  }

  /**
   * いまのスタジオのライブが、コレクションの「作業中を見せ合う」で自動で立った回か (#859)。
   * 見せる相手が見せ合うコレクションで結び付いた閲覧者に絞られる (`seesStudioLive`)。
   */
  #studioAuto(): boolean {
    return this.#openAuthors().some((socket) =>
      readStudioAuto(socket.deserializeAttachment())
    );
  }

  /** その接続に送る、受け付けているかの知らせ (接続ごとに中身が違う)。 */
  #reactionsNoticeFor(
    socket: WebSocket,
    accepting: boolean = this.#reactionsAccepting()
  ): string {
    const attachment: unknown = socket.deserializeAttachment();
    if (this.ctx.getTags(socket).includes(AUTHOR_TAG)) {
      // 作者のエディタには設定そのものを渡す (スイッチの表示を揃える)。
      return reactionsNotice(readLiveReactions(attachment), false);
    }
    return reactionsNotice(
      accepting,
      readSenderAttachment(attachment) !== null
    );
  }

  /**
   * 突き合わせの結果 (ライブ中か・受け付けの設定 — #206) を作者の接続に書き付ける。
   *
   * D1 から読んだ値で、突き合わせのたびに呼ばれる。インスタンス変数に持たないのは
   * hibernate で消えるため (ADR 0017 の「状態を持たない」)。
   */
  #applyAuthorState(
    authors: readonly WebSocket[],
    state: {
      readonly onAir: boolean;
      readonly studioOnAir: boolean;
      readonly studioAuto: boolean;
      readonly liveReactions: boolean;
    }
  ): void {
    for (const socket of authors) this.#writeAuthor(socket, state);
  }

  /** 作者の接続の覚え書きの一部を書き換える。値が変わらなければ書かない。 */
  #writeAuthor(socket: WebSocket, patch: Partial<AuthorAttachment>): void {
    const current = readAuthorAttachment(socket.deserializeAttachment());
    // 繋いだ時刻が読めない接続は失効の側に倒れている (`lastSeenAt`)。書き直しで
    // 「今繋いだ」に化けさせない。
    if (current === null) return;
    const next: AuthorAttachment = { ...current, ...patch };
    if (
      next.liveReactions === current.liveReactions &&
      next.wantsLive === current.wantsLive &&
      next.liveScope === current.liveScope &&
      next.onAir === current.onAir &&
      next.studioOnAir === current.studioOnAir &&
      next.studioAuto === current.studioAuto &&
      next.studioShareOff === current.studioShareOff &&
      next.liveFrameOff === current.liveFrameOff &&
      next.hidden === current.hidden &&
      next.mayLive === current.mayLive &&
      next.mayStudioLive === current.mayStudioLive
    ) {
      return;
    }
    try {
      socket.serializeAttachment(next);
    } catch {
      // 閉じかけの接続。次の呼び出しでは一覧に現れない。
    }
  }

  /**
   * 開いている全員へ、受け付けているかを配る (接続ごとに中身が違う)。
   *
   * 突き合わせのたびに呼ぶ (変わり目かどうかは見ない — ライブ中の知らせと同じく、今の
   * 状態だけで決まる値を毎回配るので、取りこぼしても次の突き合わせで揃う)。
   */
  #announceReactions(): void {
    const accepting = this.#reactionsAccepting();
    for (const socket of [...this.#openAuthors(), ...this.#openViewers()]) {
      this.#sendQuietly(socket, this.#reactionsNoticeFor(socket, accepting));
    }
  }

  /**
   * 接続が閉じた。作者の接続なら、ライブが終わったかを確かめる。閲覧者の接続なら、
   * ライブ中のときだけ減った数を配る。
   *
   * エディタを閉じた・タブを落とした場合はここへ来るので、**alarm を待たずに
   * その場で倒せる**。alarm が要るのは、閉じたことがこちらへ届かない切れ方
   * (回線が切れた・端末が眠った) だけ。
   */
  override async webSocketClose(socket: WebSocket): Promise<void> {
    await this.#left(socket);
  }

  /** 接続が壊れた。閉じたときと同じ扱い。 */
  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.#left(socket);
  }

  async #left(socket: WebSocket): Promise<void> {
    let author = false;
    let ownWindow = false;
    try {
      const tags = this.ctx.getTags(socket);
      author = tags.includes(AUTHOR_TAG);
      ownWindow = tags.includes(OWN_WINDOW_TAG);
    } catch {
      // この DO の接続ではない。数えようが無い。
    }
    // 閉じる返礼。新しい互換日付ではランタイムが済ませているが、重ねても害は無い。
    closeQuietly(socket);
    this.#leaving.add(socket);

    if (author) {
      this.#tellOwnWindows();
      await this.#reconcile();
      return;
    }
    if (ownWindow) {
      if (this.#ownWindows().length === 0) this.#tellEditors();
      return;
    }
    // 閲覧者が去った。ライブ中なら減った数を配る (#205 第 4 段)。この呼び出しで DO は
    // 既に起きている (ADR 0037 の「閲覧者が閉じたときにも DO を起こしうる」) ので、
    // 増えるのは課金されない送信だけ。ライブでない作品では何もしない。
    if (this.#onAir()) this.#announceViewers();
    else if (this.#studioOnAir()) this.#announceStudioViewers();
  }

  /** 数えてよい作者の接続。閉じかけ・閉じる処理の最中のものは除く。 */
  #openAuthors(): WebSocket[] {
    return this.ctx.getWebSockets(AUTHOR_TAG).filter((s) => this.#isOpen(s));
  }

  /**
   * 数えてよい閲覧者の接続 (#205 第 4 段)。作者の接続・作者本人の Cast の窓・閉じかけ・閉じる処理の最中の
   * ものは除く。混雑で断った接続は断った時点で閉じかけになるので入らない。
   */
  #openViewers(): WebSocket[] {
    return this.#viewers().filter((s) => this.#isOpen(s));
  }

  /** 閲覧者の接続。閉じかけも含む。 */
  #viewers(): WebSocket[] {
    const others = new Set([
      ...this.ctx.getWebSockets(AUTHOR_TAG),
      ...this.ctx.getWebSockets(OWN_WINDOW_TAG),
    ]);
    return this.ctx.getWebSockets().filter((s) => !others.has(s));
  }

  /**
   * いまのスタジオのライブを見せてよい閲覧者の接続 (#858 / ADR 0131)。作者が選んだ回なら所属を
   * 確かめた閲覧者、自動で立った回 (#859) なら見せ合うコレクションで結び付いた閲覧者だけ。
   */
  #openMembers(): WebSocket[] {
    const auto = this.#studioAuto();
    return this.#openViewers().filter((socket) =>
      seesStudioLive(readTieAttachment(socket.deserializeAttachment()), auto)
    );
  }

  /** いまのスタジオのライブを見せない閲覧者の接続。 */
  #openNonMembers(): WebSocket[] {
    const members = new Set(this.#openMembers());
    return this.#openViewers().filter((socket) => !members.has(socket));
  }

  /**
   * スタジオの所属者にだけ見せるライブ中であることと、所属者の閲覧者の数を、作者と所属者の
   * 接続にだけ配る (#858 / ADR 0131)。所属を確かめていない閲覧者には送らない — 限定公開の
   * 作品の URL を知るだけの人に、ライブ中であることも数も流さない。
   */
  #announceStudioViewers(): void {
    const members = this.#openMembers();
    const message = broadcastNotice(
      true,
      members.length,
      true,
      this.#studioAuto()
    );
    for (const socket of [...this.#openAuthors(), ...members]) {
      this.#sendQuietly(socket, message);
    }
  }

  /** 公開の段階が許していない向きを、作者のエディタへ知らせる (#1182)。 */
  #announceRelease(authors: readonly WebSocket[]): void {
    for (const socket of authors) {
      const author = readAuthorAttachment(socket.deserializeAttachment());
      if (author === null || (author.mayLive && author.mayStudioLive)) continue;
      this.#sendQuietly(
        socket,
        releaseNotice(author.mayLive === true, author.mayStudioLive === true)
      );
    }
  }

  #isOpen(socket: WebSocket): boolean {
    return socket.readyState === SOCKET_OPEN && !this.#leaving.has(socket);
  }

  /**
   * ライブ中であることと、今の閲覧者の数を**開いている全員** (作者・閲覧者) へ配る
   * (#205 第 4 段)。
   *
   * 呼ぶのは閲覧者の出入りと突き合わせのとき — どれも DO が既に起きている場面で、
   * 増えるのは課金されない送信だけ。1 回の出入りで閲覧者の数だけ送る (O(N)) が、
   * 間引かない (ADR 0037 の追記: 閲覧者数)。
   */
  #announceViewers(): void {
    const viewers = this.#openViewers();
    const message = broadcastNotice(true, viewers.length);
    for (const socket of [...this.#openAuthors(), ...viewers]) {
      this.#sendQuietly(socket, message);
    }
  }

  /**
   * 突き合わせを 1 本ずつ走らせる。
   *
   * D1 への問い合わせの間に、別の出入り (繋いだ直後に切れた、など) が割り込みうる。
   * 並べて走らせると、**先に読んだ古い状態が後から書かれる** — 作者が去った後に
   * フラグが立ち、鳴らす alarm も無いまま残る。走っている最中に来た分は、終わってから
   * もう一度だけ今の状態で突き合わせる。
   */
  #reconcile(): Promise<void> {
    if (this.#reconciling !== null) {
      this.#reconcileAgain = true;
      return this.#reconciling;
    }

    const run = (async () => {
      try {
        do {
          this.#reconcileAgain = false;
          await this.#reconcileOnce();
        } while (this.#reconcileAgain);
      } finally {
        this.#reconciling = null;
      }
    })();
    this.#reconciling = run;
    return run;
  }

  async #reconcileOnce(): Promise<void> {
    // 作品の ID は DO の名前 (`idFromName(sketchId)`)。名前で引かれた DO なら
    // alarm の中でも読める。読めないと D1 のどの行かが分からない。
    const sketchId = this.ctx.id.name;
    if (sketchId === undefined) {
      console.error("同期チャネルの名前 (作品 ID) を読めませんでした");
      return;
    }

    // まだ始まっていない回を、段階が戻った後に始めない (#1182)。続いている回は触らない。
    this.#recheckRelease(false);

    const now = Date.now();
    const timing = presenceTimingFrom(this.env);

    const { fresh, stale } = splitAuthors(
      this.#openAuthors().map((socket) => ({
        socket,
        seenAt: lastSeenAt(
          readConnectedAt(socket.deserializeAttachment()),
          this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? null
        ),
      })),
      now,
      timing.staleMs
    );
    // 生きていれば繋ぎ直してくる (エディタは `LIVE_STALE_CODE` を再接続として扱う)。
    for (const { socket } of stale) {
      closeQuietly(socket, LIVE_STALE_CODE, "stale");
    }
    if (stale.length > 0) this.#tellOwnWindows();
    const present = fresh.length > 0;
    // ライブを選んでいる作者の接続が 1 本でもあるか (#691 / ADR 0108)。作者がいるだけでは
    // ライブにしない。
    const wanted = fresh.some(({ socket }) =>
      readWantsLiveFor(socket.deserializeAttachment(), "public")
    );
    // スタジオの所属者にだけ見せるライブを選んでいる接続があるか (#858 / ADR 0131)。向きは
    // 選んだときに作者が送ってくるので、選んだ後に公開範囲を変えても別の向きには化けない。
    const studioWanted = fresh.some(({ socket }) =>
      readWantsLiveFor(socket.deserializeAttachment(), "studio")
    );
    // コレクションの「作業中を見せ合う」で自動で見せてよいか (#859 / ADR 0131 決定 10)。
    // 作者が在席していて、**生きているタブのどれも**「この回はスタジオに見せない」を選んで
    // いないとき。1 つのタブで止めれば、ほかのタブが開いていても止まる (見せない側に倒す)。
    // 公開の段階が許していなければ見せない (#1182)。
    const studioAuto =
      fresh.some(({ socket }) =>
        readMayStudioLive(socket.deserializeAttachment())
      ) &&
      !fresh.some(({ socket }) =>
        readStudioShareOff(socket.deserializeAttachment())
      );

    // **先に次の起床を決める。** この後の D1 への書き込みが落ちても、DO ごと
    // 落ちても、次の起床が同じ突き合わせをやり直す。
    if (present) await this.#armAlarm(now + timing.sweepMs);

    let live: boolean;
    let studioLive: boolean;
    let studioAutoLive: boolean;
    let attendable: boolean;
    let liveReactions: boolean;
    try {
      ({
        live,
        studioLive,
        studioAuto: studioAutoLive,
        attendable,
        liveReactions,
      } = await syncLiveSince(
        this.env.DB,
        sketchId,
        wanted,
        now,
        studioWanted,
        studioAuto
      ));
    } catch (error) {
      console.error("ライブのフラグを合わせられませんでした", sketchId, error);
      // 作者がもういなくても、書けるまで起き直す。ここで諦めると、下ろし損ねたフラグが
      // 鳴らす alarm も無いまま残る。
      await this.#armAlarm(now + timing.sweepMs);
      return;
    }

    // 編集の回の区切り (#679 / ADR 0108)。作者の接続が切れた (最後の 1 本が閉じた・失効した)
    // なら区切る。作者がいる間は 30 分保存が無いときだけ区切る (alarm が 60 秒ごとに見る)。
    // 書けなければ起き直してやり直す (下で alarm を消さない) — それでも区切り損ねた版は、
    // 日次の Cron が回収する。
    let sealPending = false;
    try {
      await this.#sealAndAnnounce(sketchId, present, now);
    } catch (error) {
      console.error("編集の回を区切れませんでした", sketchId, error);
      sealPending = true;
      await this.#armAlarm(now + timing.sweepMs);
    }

    // 今の姿を知らせる (#205)。変わり目かどうかは見ない — 今の状態だけで決まる値を
    // 毎回配るので、取りこぼしても次の突き合わせで揃う。作者がいる間の起床 (60 秒
    // ごと) でも 1 通ずつ流れるが、送信は課金されない (ADR 0017)。ライブ中なら閲覧者の
    // 数も載せて作者にも送る — 作者が繋いだ直後の数はここで届く (第 4 段)。
    // ライブ中かと受け付けの設定 (#206) を、D1 から読み直した値で作者の接続に書き付ける。
    // 作者が繋いだとき・ライブを選び直したとき・受け付けを切り替えたとき
    // (`refreshReactions`)・alarm の起床のたびにここを通る。
    const authors = fresh.map(({ socket }) => socket);
    this.#applyAuthorState(authors, {
      onAir: live,
      studioOnAir: studioLive,
      studioAuto: studioAutoLive,
      liveReactions,
    });
    // 許していない向きがあれば、ライブ中かの知らせより先に理由を渡す (#1182)。
    this.#announceRelease(authors);

    // 作業中だけの画像 (#919 / ADR 0144) は、作業が終わった・作者が止めた時点で消す。変わり目か
    // どうかは見ない — 今の状態だけで決めるので、消し損ねても次の突き合わせが消す (作者が
    // もういなければ、下で alarm を残して起き直す)。R2 の削除は、無いものを消しても失敗せず、
    // 課金もされない。
    const framePending = !(await this.#dropFrameUnlessAccepted());
    if (framePending) await this.#armAlarm(now + timing.sweepMs);

    if (live) {
      this.#announceViewers();
      this.#announceReactions();
      return;
    }
    if (studioLive) {
      // スタジオの所属者にだけ見せるライブ中 (#858 / ADR 0131)。作者と所属者にはライブ中と
      // 数を、ほかの閲覧者にはライブ中ではないことを配る。リアクションは受けない (ADR 0131
      // 決定 6 — #762 で扱う)。作者がいるので失効を見に起き続ける (alarm は上で張った)。
      this.#announceStudioViewers();
      for (const socket of this.#openNonMembers()) {
        this.#sendQuietly(socket, broadcastNotice(false));
      }
      this.#notifyViewers(reactionsNotice(false, false));
      return;
    }
    // ライブでないことを全員に配る。作者のエディタも、選んだライブが始まっていない
    // (限定公開へ変えた・別のタブで終えた) ことをこれで知る。
    this.#notifyAll(broadcastNotice(false));
    // ライブでなければ受け付けない。閲覧側は送るボタンを引っ込める。
    this.#notifyViewers(reactionsNotice(false, false));

    if (!attendable) {
      // 作者はいるが、在席できない作品だった (凍結した・消した)。繋いだままにしても
      // alarm が回り続けるだけなので、理由を付けて閉じる。
      for (const socket of authors) {
        closeQuietly(socket, LIVE_ENDED_CODE, "not attendable");
      }
    } else if (present) {
      // 作者がいる間は、ライブでなくても失効を見に起きる (在席が終わったことを知るため)。
      return;
    }
    // 作者のいない作品は起きなくてよい。区切りを書き損ねた・画像を消し損ねたなら、やり直しに
    // 起きる。
    if (sealPending || framePending) return;
    if ((await this.ctx.storage.getAlarm()) !== null) {
      await this.ctx.storage.deleteAlarm();
    }
  }

  /**
   * 編集の回を区切り、区切れたら新しい顔の版を全員へ流す (#679)。区切る版が無ければ
   * 何も書かない (1 文の UPDATE が空振りする)。
   *
   * 作者がいなければ必ず区切る。作者がいれば、最後の保存から区切りの時間が過ぎたときだけ。
   */
  async #sealAndAnnounce(
    sketchId: string,
    present: boolean,
    now: number
  ): Promise<void> {
    const result = present
      ? await sealEditIfIdle(
          this.env.DB,
          sketchId,
          now - editSealIdleMsFrom(this.env),
          now
        )
      : await sealEdit(this.env.DB, sketchId, now);
    if (result === null) return;
    this.#notifyAll(revisionNotice(result.revision));
    if (result.unsyncedBy === null) return;
    // 顔にした版がまだ Gist に無い (#1173)。作者の送り手を急ぎで起こす。起こせなくても滞留の網が
    // 起こす — 区切りのやり直しには数えない。
    await wakeGistSync(result.unsyncedBy, true).catch((error: unknown) => {
      console.error(
        "Gist への同期を起こせませんでした",
        result.unsyncedBy,
        error
      );
    });
  }

  /** 閲覧者だけに送る。 */
  #notifyViewers(message: string): void {
    for (const socket of this.#viewers()) this.#sendQuietly(socket, message);
  }

  /** 開いている全員 (作者・閲覧者) へ送る。 */
  #notifyAll(message: string): void {
    for (const socket of [
      ...this.ctx.getWebSockets(AUTHOR_TAG),
      ...this.#viewers(),
    ]) {
      this.#sendQuietly(socket, message);
    }
  }

  /** 送る。閉じかけの接続に当たっても、他の処理を止めない (`publish` と同じ)。 */
  #sendQuietly(socket: WebSocket, message: string): void {
    try {
      socket.send(message);
    } catch {
      // この接続はもう使えない。次の呼び出しでは一覧に現れない。
    }
  }

  /**
   * 次の起床を決める。**既に決まっていれば動かさない。**
   *
   * 動かすと、作者が繋ぎ直すたびに起床が先へ逃げ、失効を見に起きないまま
   * 時間が過ぎる。alarm の中から呼ばれたときは、鳴った分はもう消えているので
   * 新しく決まる。
   */
  async #armAlarm(at: number): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(at);
    }
  }
}
