/**
 * 作業中だけの画像 (#919 / ADR 0144) の決まり。
 *
 * 作業中の作品の実行結果を、作者のエディタが小さく撮って送り、コレクションのページのタイルに
 * だけ出す。作者が作品の顔として登録するサムネイル (ADR 0134) とは**別物**で、置き場・台帳・
 * 配信の経路のどれも共有しない (登録画像・動画・公開カード・過去の版には反映しない)。
 *
 * ここには D1 にも R2 にも触らない純ロジックだけを置く。「誰に見せてよいか」「まだ出してよいか」を
 * ここ 1 か所で決め、単体テストで固定する。
 *
 * - **見せる相手は、その作品に結び付いたスタジオの所属者だけ** (`seesLiveFrame`)。公開のライブの
 *   作品でも変わらない — 公開しているのは保存した版で、撮った画像 (カメラの映像が入りうる) ではない
 * - **その回だけのもの。** 画像は撮ったときの回 (`liveFrameSession`) の名札を持ち、回が替わった・
 *   終わったものは、置き場に残っていても出さない
 * - 回が続いていても期限 (`LIVE_FRAME_TTL_MS`) で出さなくなる
 */

import type { Sketch } from "../sketches/sketch";
import { seesStudioLive, type StudioTie } from "../studios/live-tie";
import { isStudioLive, showsLiveMark } from "./presence";

/** 形式は JPEG 1 つ。写真に近い画面でも小さく、どのブラウザの canvas も書き出せる。 */
export const LIVE_FRAME_MIME = "image/jpeg";

/** 縮小後の長辺 (px)。タイルの幅 (最大 320px ほど) の 1.5 倍。 */
export const LIVE_FRAME_EDGE = 480;

/** JPEG の画質 (`canvas.toBlob` の値)。 */
export const LIVE_FRAME_QUALITY = 0.7;

/**
 * 受け取る上限 (バイト)。ふつうは 10〜40 KB で、全面がノイズの画面でもこれに届かない。
 * 上限があるのは、送り手のブラウザを信用しないため (`MAX_THUMBNAIL_BYTES` と同じ)。
 */
export const MAX_LIVE_FRAME_BYTES = 256 * 1024;

/** 撮ってから出してよい長さ。回が終われば即座に消すので、これは消し損ねへの歯止め。 */
export const LIVE_FRAME_TTL_MS = 2 * 60 * 60 * 1000;

/** 撮る間隔の下限。保存が続いても、これより細かくは撮らない (最後の 1 枚は必ず撮る)。 */
export const LIVE_FRAME_CAPTURE_INTERVAL_MS = 15_000;

/** コレクションのページが作業中のタイルを引き直す間隔 (#919 の決定)。 */
export const LIVE_FRAME_REFRESH_MS = 30_000;

/** キーの前置き。リビジョンのコピー (`gists/`)・サムネイル (`thumbs/`) と混ざらないよう分ける。 */
export const LIVE_FRAME_KEY_PREFIX = "live-frames/";

/**
 * 作品の画像のキー。**1 作品に 1 つだけ**で、撮るたびに上書きする — 途中の画像を残さず、
 * 消す側が「今あるもの」を探さずに済む。
 */
export function liveFrameKey(sketchId: string): string {
  return `${LIVE_FRAME_KEY_PREFIX}${sketchId}`;
}

/** 画像の判断に要る作品の状態。 */
export type LiveFrameSubject = Pick<
  Sketch,
  | "visibility"
  | "currentRevision"
  | "gistDeletedAt"
  | "liveSince"
  | "studioLiveSince"
  | "studioLiveAuto"
  | "listingHold"
  | "moderationHold"
>;

/** 今の作業の回。 */
export interface LiveFrameSession {
  /** 回の名札。始まった時刻と見せ方から作るので、終わって始め直せば別の値になる。 */
  readonly key: string;
  /** コレクションの「作業中を見せ合う」で自動で立った回か (#859)。見せる相手が狭い。 */
  readonly auto: boolean;
}

/**
 * 今の作業の回。作業中として見せてよい状態でなければ null。
 *
 * 作業中の棚・タイルに並ぶ条件と同じにする: 公開のライブ (`showsLiveMark`) かスタジオのライブ
 * (`isStudioLive`) が立っていて (どちらも凍結した作品では立たない)、雛形のまま・運営の処分で
 * 止まっている作品でないこと (`store.ts` の `LIVE_SKETCH_CONDITION`・`STUDIO_LIVE_SKETCH_CONDITION`)。
 *
 * 見せ方 (公開・選んだスタジオ・自動) も名札に入れる。途中で見せる相手が変わったら、前の
 * 見せ方で撮った画像を持ち越さない。
 */
export function liveFrameSession(
  subject: LiveFrameSubject
): LiveFrameSession | null {
  if (subject.listingHold !== null || subject.moderationHold !== null) {
    return null;
  }
  if (showsLiveMark(subject)) {
    return { key: `public:${String(subject.liveSince)}`, auto: false };
  }
  if (!isStudioLive(subject)) return null;
  const auto = subject.studioLiveAuto;
  return {
    key: `${auto ? "auto" : "studio"}:${String(subject.studioLiveSince)}`,
    auto,
  };
}

/**
 * その回の画像を、その結び付きの人に見せてよいか。
 *
 * スタジオのライブの線 (`seesStudioLive`) をそのまま使う。公開のライブも「結び付いた所属者」まで
 * — 結び付きの無い人 (所属していない・未ログイン・作品の出ていないスタジオの人) には見せない。
 */
export function seesLiveFrame(
  session: LiveFrameSession,
  tie: StudioTie
): boolean {
  return seesStudioLive(tie, session.auto);
}

/** 画像に添えて置く値 (R2 の customMetadata)。 */
export interface LiveFrameMeta {
  /** 撮った版。 */
  readonly revision: string;
  /** 撮ったときの回 (`LiveFrameSession.key`)。 */
  readonly session: string;
  /** 受け取った時刻 (エポックミリ秒)。 */
  readonly takenAt: number;
  /** 出してよい期限 (エポックミリ秒)。 */
  readonly expiresAt: number;
}

/** 受け取った時刻から、添える値を作る。 */
export function liveFrameMeta(
  revision: string,
  session: LiveFrameSession,
  now: number
): LiveFrameMeta {
  return {
    revision,
    session: session.key,
    takenAt: now,
    expiresAt: now + LIVE_FRAME_TTL_MS,
  };
}

/** customMetadata は文字列だけなので、書くときに直す。 */
export function formatLiveFrameMeta(
  meta: LiveFrameMeta
): Record<string, string> {
  return {
    revision: meta.revision,
    session: meta.session,
    takenAt: String(meta.takenAt),
    expiresAt: String(meta.expiresAt),
  };
}

function readTime(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,15}$/.test(value)) return null;
  return Number(value);
}

/** {@link formatLiveFrameMeta} の逆。欠けている・読めないなら null (= 出さない・消してよい)。 */
export function readLiveFrameMeta(
  metadata: Readonly<Record<string, string>> | undefined
): LiveFrameMeta | null {
  const takenAt = readTime(metadata?.takenAt);
  const expiresAt = readTime(metadata?.expiresAt);
  const { revision, session } = metadata ?? {};
  if (takenAt === null || expiresAt === null) return null;
  if (!revision || !session) return null;
  return { revision, session, takenAt, expiresAt };
}

/** 期限を過ぎたか。**期限ちょうどは過ぎている。** */
export function isLiveFrameExpired(meta: LiveFrameMeta, now: number): boolean {
  return now >= meta.expiresAt;
}

/** 置いてある画像を今の回のものとして出してよいか。 */
export function isLiveFrameCurrent(
  meta: LiveFrameMeta,
  session: LiveFrameSession,
  now: number
): boolean {
  return meta.session === session.key && !isLiveFrameExpired(meta, now);
}

/** 配る URL。`version` は見分けるためだけの値で、サーバは見ない (常に今の 1 枚を返す)。 */
export function liveFramePath(sketchId: string, version?: string): string {
  const path = `/api/sketches/${encodeURIComponent(sketchId)}/live-frame`;
  return version === undefined
    ? path
    : `${path}?v=${encodeURIComponent(version)}`;
}

/** 画像の見分け。撮るたびに変わり、変わったときだけ読み直せばよい。 */
export function liveFrameVersion(meta: LiveFrameMeta): string {
  return meta.takenAt.toString(36);
}

/** 受け取りを断る理由 (`jsonError` に渡す)。 */
export interface LiveFrameRejection {
  readonly status: 404 | 409;
  readonly code: "not_found" | "stale_revision" | "not_live";
  readonly message: string;
}

/**
 * 送られてきた画像を置いてよいか。置いてよければ今の回を返す。
 *
 * 1. **作者だけ。** 他人の作品は「見つからない」と答える (存在を漏らさない)
 * 2. **作業中であること。** 止めた・終わった後に届いたものは置かない
 * 3. **作者から見て、見せる相手のいる結び付きがあること。** 無ければ誰にも配れないので預からない
 * 4. **今の版を撮ったものであること。** 古い版の画像を最新として出さない
 *
 * 作者が撮るのを止めているかは接続 (Durable Object) が知っているので、ここでは見ない
 * (`presence.ts` の `acceptsLiveFrames`)。
 */
export function planLiveFrameUpload(
  sketch: LiveFrameSubject & Pick<Sketch, "ownerId">,
  userId: number,
  ownerTie: StudioTie,
  revision: string | null
): LiveFrameSession | LiveFrameRejection {
  if (sketch.ownerId !== userId) {
    return {
      status: 404,
      code: "not_found",
      message: "作品が見つかりません",
    };
  }
  const session = liveFrameSession(sketch);
  if (session === null || !seesLiveFrame(session, ownerTie)) {
    return {
      status: 409,
      code: "not_live",
      message: "この作品はいまスタジオに見せていません",
    };
  }
  if (revision === null || revision !== sketch.currentRevision) {
    return {
      status: 409,
      code: "stale_revision",
      message: "作品の今の版を撮った画像ではありません",
    };
  }
  return session;
}

export function isLiveFrameRejection(
  plan: LiveFrameSession | LiveFrameRejection
): plan is LiveFrameRejection {
  return "status" in plan;
}
