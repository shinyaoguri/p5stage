/**
 * 同期配信で交わすメッセージ (Phase 4-2 / ADR 0017)。
 *
 * `packages/shared/src/protocol.ts` (本体 ⇄ ランナー) と違って、これは**本体の中**
 * だけの取り決め — サーバ (Durable Object) と、作品ページで動くクライアントの間。
 * そのため shared には置かず、サーバとクライアントの両方から引ける純ロジックとして
 * ここに置く (`save-panel.ts` が `lib/sketches/content.ts` を引くのと同じ作法)。
 *
 * 流すのは**リビジョン SHA だけ**。中身は D1 のポインタ → R2 の不変オブジェクトで
 * 配る道が既にあり (ADR 0011)、DO に他者のコードを溜める理由が無い。
 */

import { isRevisionSha } from "../sketches/revision-view";

/**
 * 生存確認の往復。
 *
 * この 2 つは Durable Object の `setWebSocketAutoResponse` に登録するので、
 * **DO を起こさずに返る** (wall-clock を消費しないので duration 課金も無い —
 * ADR 0017)。中間プロキシがアイドル接続を切る環境で、再接続の往復より安く保つ。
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
 * 「この作品はいま配信できない」を伝える close code (作者の接続だけ — ADR 0037)。
 *
 * 限定公開・未保存・凍結した作品に作者として繋いだとき。**繋ぎ直しても同じ**なので、
 * エディタは作品の状態が変わるまで繋ぎにいかない (公開へ変えた・初めて保存した)。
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
 * 作品がいま配信中か (#205 / ADR 0037)。閲覧側は作品ページの「配信中」の印を出し入れする。
 *
 * 送るのは閲覧者が繋いだとき (その時点の姿) と、作者の出入りを突き合わせたとき。
 * 作品ページの HTML は共有キャッシュに載っていて最大 60 秒古く、開いたままのページは
 * 読み直さない限り変わらない。**繋いでいる閲覧者にはここで今の姿を渡す。**
 *
 * 配信中なら、今この作品に繋いでいる閲覧者の数 (`viewers`) も載せる (第 4 段 —
 * ADR 0037 の追記)。作者の接続は数えない。配信中でなければ数は載せない (出す場所が無い)。
 */
export interface BroadcastNotice {
  readonly type: "broadcast";
  readonly live: boolean;
  /** 閲覧者の接続の数。配信中でないとき・読めないときは null。 */
  readonly viewers: number | null;
}

/**
 * 配る形に整える。数は配信中のときだけ載せる。
 *
 * 限定公開の作品ページもチャネルには繋ぐ (版の追従のため)。配信中になるのは
 * 公開作品だけなので、配信中でないときに数を載せないことで、限定公開の作品の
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

/** 閲覧側が受け取る知らせ。 */
export type LiveMessage = RevisionNotice | BroadcastNotice;

/**
 * 受信データを読み取る。妥当でなければ null。
 *
 * 送り主は自分たちのサーバだが、**受けた値はそのまま次の要求の URL に入る**ので
 * 形を確かめる。`isRevisionSha` は作品ページの `?rev=` と同じ足切りで、ここを
 * 通さないと `/api/sketches/<id>/revisions/<なんでも>` を組ませる口になる。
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
  const { type, revision, live, viewers } = value as {
    type?: unknown;
    revision?: unknown;
    live?: unknown;
    viewers?: unknown;
  };
  if (type === "broadcast") {
    if (typeof live !== "boolean") return null;
    // 数が壊れていても、配信中かどうかは伝える (数が出ないだけ)。配信中でなければ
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
