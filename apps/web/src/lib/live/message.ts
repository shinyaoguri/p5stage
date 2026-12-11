/**
 * 同期配信で交わすメッセージ (Phase 4-2 / ADR 0017)。
 *
 * `packages/shared/src/protocol.ts` (本体 ⇄ ランナー) と違って、これは**本体の中**
 * だけの取り決め — サーバ (Durable Object) と、作品ページで動くクライアントの間。
 * そのため shared には置かず、サーバとクライアントの両方から引ける純ロジックとして
 * ここに置く (`save-panel.ts` が `lib/sketches/content.ts` を引くのと同じ作法)。
 *
 * 版について流すのは**リビジョン SHA だけ**。中身は D1 のポインタ → R2 の不変オブジェクトで
 * 配る道が既にあり (ADR 0011)、DO に他者のコードを溜める理由が無い。
 *
 * 閲覧者から受け取るのはリアクションだけ (#206 / ADR 0039)。その形 (閲覧者 → DO) は
 * `reactions.ts` が持ち、ここは DO から配る側の形と、作者のエディタが送るライブの選択
 * (`liveRequest` — #691 / ADR 0108) を持つ。
 */

import { isRevisionSha } from "../sketches/revision-view";

import {
  isReactionKind,
  type ReactionFrom,
  type ReactionKind,
} from "./reactions";

/**
 * 生存確認の ping / pong。
 *
 * この 2 つは Durable Object の `setWebSocketAutoResponse` に登録するので、
 * **DO を起こさずに返る** (wall-clock を消費しないので duration 課金も無い —
 * ADR 0017)。中間プロキシがアイドル接続を切る環境で、再接続のラウンドトリップより安く保つ。
 */
export const LIVE_PING = "ping";
export const LIVE_PONG = "pong";

/**
 * 「購読は受け付けられない」を伝える close code (作品あたりの上限超過)。
 *
 * 4000-4999 はアプリケーション用。**これを区別できないと、クライアントは
 * 混雑と障害を同じに扱って再接続を投げ続ける**ことになる。
 */
export const LIVE_BUSY_CODE = 4001;

/**
 * 「この作品には作者として繋げない」を伝える close code (作者の接続だけ — ADR 0037)。
 *
 * 未保存・凍結した作品に作者として繋いだとき (#691 / ADR 0108 からは公開範囲を問わず
 * 在席するので、限定公開では使わない)。**繋ぎ直しても同じ**なので、エディタは作品の
 * 状態が変わるまで繋ぎにいかない (初めて保存した)。
 */
export const LIVE_ENDED_CODE = 4002;

/**
 * 「生存確認が途絶えたので切った」を伝える close code (作者の接続だけ — ADR 0037)。
 *
 * 回線が切れた・端末が眠った接続は、こちらから見ると繋がったままに見える。
 * 生存確認の間が空いた接続は Durable Object が失効させてこれで閉じる。届いたなら
 * 相手は生きているので、**エディタは普通に繋ぎ直す** (混雑の 4001 とは逆)。
 */
export const LIVE_STALE_CODE = 4003;

/**
 * 「リアクションを送りすぎたので切った」を伝える close code (閲覧者の接続だけ —
 * ADR 0039)。
 *
 * 捨てられるリアクション (受け付けていない・間隔を守っていない) を短い間に何度も
 * 送ってきた接続を Durable Object が閉じる。画面のボタンは間隔を守るので、普通に
 * 使っていて届くことはない。**閲覧者は普通に繋ぎ直す** — 版の追従まで止める理由は無く、
 * 繋ぎ直しは 1 回ぶんの要求として数えられるので、送り続ける側の手間になる。
 */
export const LIVE_REACTION_ABUSE_CODE = 4004;

/**
 * 作者のエディタが送る「ライブを始める / 終える」(#691 / ADR 0108)。
 *
 * 接続 (タブ) ごとの選択で、Durable Object は作者の接続の覚え書きに持つ。どれか 1 本でも
 * 選んでいればライブにする (公開作品のとき)。**作者の接続から来たものだけ**を読む —
 * 閲覧者が送っても作者のタグが無いので無視される (`channel.ts`)。
 */
export interface LiveRequest {
  readonly type: "live";
  readonly on: boolean;
}

/** ライブの選択を送る文字列にする。 */
export function liveRequest(on: boolean): string {
  const request: LiveRequest = { type: "live", on };
  return JSON.stringify(request);
}

/** 受けた値をライブの選択として読む。読めなければ null。正しい要求は 30 文字に満たない。 */
export function parseLiveRequest(data: unknown): boolean | null {
  if (typeof data !== "string" || data.length > 64) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { type, on } = value as { type?: unknown; on?: unknown };
  return type === "live" && typeof on === "boolean" ? on : null;
}

/** 版が進んだ。閲覧側はこれを受けて中身を取り直す。 */
export interface RevisionNotice {
  readonly type: "revision";
  readonly revision: string;
}

/** 配る形に整える。 */
export function revisionNotice(revision: string): string {
  const notice: RevisionNotice = { type: "revision", revision };
  return JSON.stringify(notice);
}

/**
 * 作品がいまライブ中か (#205 / ADR 0037)。閲覧側は作品ページの「ライブ」の表示を
 * 出し入れする。
 *
 * 送るのは閲覧者が繋いだとき (その時点の姿) と、作者の出入りを突き合わせたとき。
 * 作品ページの HTML は共有キャッシュに載っていて最大 60 秒古く、開いたままのページは
 * 読み直さない限り変わらない。**繋いでいる閲覧者にはここで今の姿を渡す。**
 *
 * ライブ中なら、今この作品に繋いでいる閲覧者の数 (`viewers`) も載せる (第 4 段 —
 * ADR 0037 の追記)。作者の接続は数えない。ライブ中でなければ数は載せない (出す場所が無い)。
 */
export interface BroadcastNotice {
  readonly type: "broadcast";
  readonly live: boolean;
  /** 閲覧者の接続の数。ライブ中でないとき・読めないときは null。 */
  readonly viewers: number | null;
}

/**
 * 配る形に整える。数はライブ中のときだけ載せる。
 *
 * 限定公開の作品ページもチャネルには繋ぐ (版の追従のため)。ライブ中になるのは
 * 公開作品だけなので、ライブ中でないときに数を載せないことで、限定公開の作品の
 * 閲覧者数をどこにも流さない。
 */
export function broadcastNotice(
  live: boolean,
  viewers: number | null = null
): string {
  const notice: Omit<BroadcastNotice, "viewers"> & { viewers?: number } =
    live && viewers !== null
      ? { type: "broadcast", live, viewers }
      : { type: "broadcast", live };
  return JSON.stringify(notice);
}

/** 閲覧者の数として読めるか。0 以上の整数だけ。 */
function readViewers(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * いまリアクションを受け付けているか (#206 / ADR 0039)。接続ごとに中身が違う。
 *
 * - `accepting` … ライブ中で、作者がこの作品で受け付けをオンにしている。作者の
 *   エディタにはライブ中かどうかに関わらず設定の値を送る (スイッチの表示を揃えるため)
 * - `canSend` … この接続から送れるか (ログインしていて、作者本人ではない — Worker が
 *   繋ぐときに確かめた)。作者の接続では常に false
 *
 * 閲覧側は両方が true のときだけ送るボタンを出す。送れない人にも、届いた
 * リアクションは見せる (#206 の決めたこと 2)。
 */
export interface ReactionsNotice {
  readonly type: "reactions";
  readonly accepting: boolean;
  readonly canSend: boolean;
}

/** 配る形に整える。 */
export function reactionsNotice(accepting: boolean, canSend: boolean): string {
  const notice: ReactionsNotice = { type: "reactions", accepting, canSend };
  return JSON.stringify(notice);
}

/**
 * 閲覧者が送ったリアクション (#206 / ADR 0039)。作者のエディタと全閲覧者 (送った
 * 本人を含む) へ配る。
 *
 * `from` は Worker がセッションから確かめて DO に渡した送り主で、閲覧者が名乗った
 * 値ではない。利用者 ID は配らない (画面に出すのは名前とアイコンだけ)。
 */
export interface ReactionNotice {
  readonly type: "reaction";
  readonly kind: ReactionKind;
  readonly from: ReactionFrom;
}

/** 配る形に整える。 */
export function reactionNotice(kind: ReactionKind, from: ReactionFrom): string {
  const notice: ReactionNotice = {
    type: "reaction",
    kind,
    from: { login: from.login, avatarUrl: from.avatarUrl },
  };
  return JSON.stringify(notice);
}

/** GitHub のログイン名の上限 (39 文字) に余裕を持たせた足切り。 */
const MAX_LOGIN_LENGTH = 64;

/** 送り主として読めるか。 */
function readFrom(value: unknown): ReactionFrom | null {
  if (typeof value !== "object" || value === null) return null;
  const { login, avatarUrl } = value as {
    login?: unknown;
    avatarUrl?: unknown;
  };
  if (
    typeof login !== "string" ||
    login === "" ||
    login.length > MAX_LOGIN_LENGTH
  ) {
    return null;
  }
  return { login, avatarUrl: typeof avatarUrl === "string" ? avatarUrl : null };
}

/** 閲覧側が受け取る知らせ。 */
export type LiveMessage =
  RevisionNotice | BroadcastNotice | ReactionsNotice | ReactionNotice;

/**
 * 受信データを読み取る。妥当でなければ null。
 *
 * 送り主は自分たちのサーバだが、**受けた値はそのまま次の要求の URL に入る**ので
 * 形を確かめる。`isRevisionSha` は作品ページの `?rev=` と同じ足切りで、ここを
 * 通さないと `/api/sketches/<id>/revisions/<なんでも>` を組ませる抜け道になる。
 */
export function parseLiveMessage(data: unknown): LiveMessage | null {
  if (typeof data !== "string") return null;

  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }

  if (typeof value !== "object" || value === null) return null;
  const { type, revision, live, viewers, accepting, canSend, kind, from } =
    value as {
      type?: unknown;
      revision?: unknown;
      live?: unknown;
      viewers?: unknown;
      accepting?: unknown;
      canSend?: unknown;
      kind?: unknown;
      from?: unknown;
    };
  if (type === "reactions") {
    if (typeof accepting !== "boolean" || typeof canSend !== "boolean") {
      return null;
    }
    return { type: "reactions", accepting, canSend };
  }
  if (type === "reaction") {
    // 一覧に無い種類は出さない (DO が捨てているはずだが、画面に出す値なので確かめる)。
    if (!isReactionKind(kind)) return null;
    const sender = readFrom(from);
    if (sender === null) return null;
    return { type: "reaction", kind, from: sender };
  }
  if (type === "broadcast") {
    if (typeof live !== "boolean") return null;
    // 数が壊れていても、ライブ中かどうかは伝える (数が出ないだけ)。ライブ中でなければ
    // 数は意味を持たない。
    return {
      type: "broadcast",
      live,
      viewers: live ? readViewers(viewers) : null,
    };
  }
  if (type !== "revision") return null;
  if (typeof revision !== "string" || !isRevisionSha(revision)) return null;

  return { type: "revision", revision };
}
