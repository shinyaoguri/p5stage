/**
 * ライブ中の作品に閲覧者が送るリアクション (#206 / ADR 0039)。
 *
 * 閲覧者 → Durable Object → 作者のエディタと全閲覧者、と流れて、画面の端にふわっと
 * 出て消える。**保存しない** (D1 にも R2 にも書かず、いいねにも数えない)。
 *
 * ここには Durable Object にも D1 にも触らない純ロジックだけを置く (`presence.ts` と
 * 同じ切り方)。本体 (`channel.ts`) は実物の WebSocket でしか動かないので、「何を
 * 送れて、誰が送れて、どの頻度まで通すか」をここへ出して単体テストで固定する。
 *
 * ## 送り主はクライアントに名乗らせない
 *
 * 送り主 (利用者 ID・login・アバター) は、閲覧者の接続を開くときに **Worker が
 * セッションから確かめて** Durable Object へ渡す (`viewerChannelUrl`)。DO はそれを
 * 接続の覚え書き (`serializeAttachment`) に持ち、配るリアクションに付ける。閲覧者が
 * 送るのは種類 (`kind`) だけで、送り主を名乗る欄は無い (なりすまし防止)。
 */

import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";
import type { BroadcastSubject } from "./presence";
import { canBroadcast, readEnvironment } from "./presence";
import { NO_STUDIO_TIE, type StudioTie } from "../studios/live-tie";

/**
 * 送れるリアクションの一覧。**種類を持つのはここ 1 か所。**
 *
 * 自由入力は無い。DO は一覧に無い種類を捨て (`isReactionKind`)、画面は一覧から
 * ボタンを並べる。`id` は通信に載る名前で、絵文字そのものを通信に載せないのは
 * 異体字セレクタ (U+FE0F) の有無で同じ絵文字が別の文字列になるため。
 */
export const REACTION_KINDS = [
  { id: "clap", emoji: "👏" },
  { id: "heart", emoji: "❤️" },
  { id: "fire", emoji: "🔥" },
  { id: "sparkles", emoji: "✨" },
  { id: "wow", emoji: "😮" },
] as const;

export type ReactionKind = (typeof REACTION_KINDS)[number]["id"];

/** 一覧にある種類か。 */
export function isReactionKind(value: unknown): value is ReactionKind {
  return REACTION_KINDS.some((kind) => kind.id === value);
}

/** 種類の見せ方 (絵文字と名前)。 */
export function reactionKindView(
  kind: ReactionKind,
  locale: Locale = "ja"
): {
  readonly emoji: string;
  readonly label: string;
} {
  const found = REACTION_KINDS.find((entry) => entry.id === kind);
  // 型が一覧から導かれているので見つからないことは無い。
  return { emoji: found?.emoji ?? "", label: sketchMessages(locale)[kind] };
}

/**
 * リアクションの送り主。Worker がセッションから確かめた値で、クライアントからは来ない。
 *
 * login とアバターはもともと公開の値 (GitHub のログイン名とアイコン)。送り主を全員に
 * 見せる理由は ADR 0039 の決定 4。
 */
export interface ReactionSender {
  readonly userId: number;
  readonly login: string;
  readonly avatarUrl: string | null;
  /** 視聴の段階を判定した Worker の環境 (`release.ts` の `judgingEnvironment`)。 */
  readonly environment?: string;
}

/** 配るときに付ける送り主 (利用者 ID は配らない — 画面に出すのは名前とアイコンだけ)。 */
export interface ReactionFrom {
  readonly login: string;
  readonly avatarUrl: string | null;
}

/**
 * 閲覧者の接続を Durable Object へ渡すときの宛先。
 *
 * 作者の経路 (`AUTHOR_CHANNEL_URL`) と同じく、**Worker が組み立てた宛先だけ**を DO は
 * 信じる。閲覧者のエンドポイントは外から来た要求の URL を捨てて、ここへ書き換えてから
 * 渡す — 外から来た値 (ヘッダ・クエリ) で送り主を名乗れないのは、宛先をまるごと
 * 作り直しているから。
 */
export const VIEWER_CHANNEL_URL = "https://sketch-channel.internal/viewer";

/**
 * 閲覧者の接続の宛先を組み立てる。送り主が無ければ (未ログイン・作者本人・ライブにできない
 * 作品) クエリを付けない。
 */
export function viewerChannelUrl(
  sender: ReactionSender | null,
  tie: StudioTie = NO_STUDIO_TIE
): string {
  const url = new URL(VIEWER_CHANNEL_URL);
  // スタジオの所属者として確かめた閲覧者 (#858 / ADR 0131)。Worker が確かめたときだけ書く。
  // `shared` は「作業中を見せ合う」コレクションで結び付いていること (#859)。
  if (tie.tied) url.searchParams.set("member", "1");
  if (tie.tied && tie.shared) url.searchParams.set("shared", "1");
  if (sender !== null) {
    url.searchParams.set("user", String(sender.userId));
    url.searchParams.set("login", sender.login);
    if (sender.avatarUrl !== null) {
      url.searchParams.set("avatar", sender.avatarUrl);
    }
    if (sender.environment !== undefined) {
      url.searchParams.set("environment", sender.environment);
    }
  }
  return url.href;
}

/**
 * DO が受けた要求から送り主を読む。読めなければ null (= 送れない閲覧者)。
 *
 * **パスが `VIEWER_CHANNEL_URL` と一致する要求だけ**を見る。Worker が書き換えていない
 * 要求 (書き換える前の古い Worker から来た要求など) は送り主なしとして扱う。
 */
export function readViewerSender(url: string): ReactionSender | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.pathname !== new URL(VIEWER_CHANNEL_URL).pathname) return null;

  const user = parsed.searchParams.get("user");
  const login = parsed.searchParams.get("login");
  if (user === null || login === null || login === "") return null;
  const userId = Number(user);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return {
    userId,
    login,
    avatarUrl: parsed.searchParams.get("avatar"),
    ...readEnvironment(parsed.searchParams.get("environment")),
  };
}

/** 閲覧者の接続の覚え書き (`serializeAttachment`)。hibernate をまたいで残る。 */
export interface ViewerAttachment {
  readonly sender: ReactionSender | null;
  /**
   * スタジオのライブ (#858 / ADR 0131) を見せてよい閲覧者か。Worker が所属と結び付きを
   * 確かめて宛先に書いてきた値だけを信じる (`readViewerTie`)。
   */
  readonly member?: boolean;
  /**
   * そのうち「作業中を見せ合う」コレクションで結び付いた閲覧者か (#859)。自動で立った回は、
   * この印のある閲覧者にだけ配る (`live-tie.ts` の `seesStudioLive`)。
   */
  readonly shared?: boolean;
}

/**
 * Worker が宛先に書いてきた結び付きの印を読む (#858 / #859)。
 * 宛先は Worker が作り直したものなので、外から来た値ではない (`readViewerSender` と同じ)。
 */
export function readViewerTie(url: string): StudioTie {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return NO_STUDIO_TIE;
  }
  if (parsed.pathname !== new URL(VIEWER_CHANNEL_URL).pathname) {
    return NO_STUDIO_TIE;
  }
  const tied = parsed.searchParams.get("member") === "1";
  return { tied, shared: tied && parsed.searchParams.get("shared") === "1" };
}

/** 閲覧者の接続の覚え書きから、結び付きの印を読む。読めなければ結び付き無し。 */
export function readTieAttachment(attachment: unknown): StudioTie {
  if (typeof attachment !== "object" || attachment === null) {
    return NO_STUDIO_TIE;
  }
  const { member, shared } = attachment as {
    member?: unknown;
    shared?: unknown;
  };
  const tied = member === true;
  return { tied, shared: tied && shared === true };
}

/** 覚え書きから送り主を読む。読めなければ null (= 送れない)。 */
export function readSenderAttachment(
  attachment: unknown
): ReactionSender | null {
  if (typeof attachment !== "object" || attachment === null) return null;
  const { sender } = attachment as { sender?: unknown };
  if (typeof sender !== "object" || sender === null) return null;
  const { userId, login, avatarUrl, environment } = sender as {
    userId?: unknown;
    login?: unknown;
    avatarUrl?: unknown;
    environment?: unknown;
  };
  if (typeof userId !== "number" || !Number.isSafeInteger(userId)) return null;
  if (typeof login !== "string" || login === "") return null;
  return {
    userId,
    login,
    avatarUrl: typeof avatarUrl === "string" ? avatarUrl : null,
    ...readEnvironment(environment),
  };
}

/** 送り主を決めるのに要る作品の状態。 */
export interface ReactionSubject extends BroadcastSubject {
  readonly ownerId: number;
}

/** 送り主を決めるのに要るログイン中の利用者 (`GitHubViewer` の部分)。 */
export interface ReactionViewer {
  readonly id: number;
  readonly login: string;
  readonly avatarUrl: string | null;
}

/**
 * 閲覧者の接続に付ける送り主。付けないなら null (= その接続からは送れない)。
 *
 * - **ログインしていない人には付けない** (#206 の決めたこと 1)
 * - **作者本人には付けない。** 自分の作品にいいねを押せないのと同じ線 (ADR 0033 の
 *   決定 1)。作者は自分のエディタでリアクションを受け取る側
 * - **ライブにできない作品 (限定公開・未保存・凍結) には付けない。** ライブでない作品は
 *   リアクションを受け付けない。限定公開の作品ページはチャネルに繋ぐ (版の追従) が、
 *   そこで閲覧者の名前を DO に渡す理由が無い
 *
 * 受け付けの設定 (作品ごと) はここでは見ない。繋いだ後に切り替えられるので、繋いだ
 * 時点で受け付けていなくても送り主は付けておく (受け付けるかは DO が送るたびに見る)。
 */
export function reactionSenderFor(
  subject: ReactionSubject,
  viewer: ReactionViewer | null
): ReactionSender | null {
  if (viewer === null) return null;
  if (viewer.id === subject.ownerId) return null;
  if (!canBroadcast(subject)) return null;
  return {
    userId: viewer.id,
    login: viewer.login,
    avatarUrl: viewer.avatarUrl,
  };
}

/**
 * 受け付けの切り替え (`PUT /api/sketches/:id/live/reactions`) の本文を読む。
 * `{ "enabled": boolean }` だけを受ける。形が違えば null (400)。
 */
export function readReactionsToggle(body: unknown): boolean | null {
  if (typeof body !== "object" || body === null) return null;
  const { enabled } = body as { enabled?: unknown };
  return typeof enabled === "boolean" ? enabled : null;
}

/**
 * 閲覧者が送るリアクション (閲覧者 → DO)。中身は種類だけ。
 *
 * 送り主の欄は無い (上の「送り主はクライアントに名乗らせない」)。
 */
export function reactionRequest(kind: ReactionKind): string {
  return JSON.stringify({ type: "react", kind });
}

/**
 * 受けた要求の上限 (文字数)。正しい要求は 40 文字に満たない。これを超える受信は
 * JSON として読まずに捨てる (受信は課金されるうえ、読む手間も DO の時間になる)。
 */
const MAX_REQUEST_LENGTH = 128;

/** 閲覧者から来たリアクションを読む。妥当でなければ null。 */
export function parseReactionRequest(data: unknown): ReactionKind | null {
  if (typeof data !== "string" || data.length > MAX_REQUEST_LENGTH) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { type, kind } = value as { type?: unknown; kind?: unknown };
  if (type !== "react" || !isReactionKind(kind)) return null;
  return kind;
}

/**
 * 1 人が送れる間隔 (ミリ秒)。**利用者ごと**に数える — 同じ人が複数のタブを開いても
 * 抜けない。画面のボタンも同じ間隔で押せなくなる (連打で数を食わない)。
 */
export const REACTION_INTERVAL_MS = 1000;

/**
 * 作品 1 つ (= DO 1 つ) から配るリアクションの、1 秒あたりの上限。
 *
 * 1 回通すと開いている全員へ 1 通ずつ送る (閲覧者 N 人なら N 通)。送信は課金されないが
 * DO の中の処理時間は増え、画面の端にも一度にそれ以上は読めない。大勢が同時に送る
 * 作品で、配る量を送り手の数に比例させないための上限 (ADR 0039 の決定 5)。
 * これで捨てた分は送り手の落ち度ではないので、違反には数えない。
 */
export const CHANNEL_REACTIONS_PER_SECOND = 10;

/** 違反を数える窓 (ミリ秒)。 */
export const REACTION_STRIKE_WINDOW_MS = 10_000;

/**
 * 窓の中でこの回数だけ捨てられた接続は閉じる (`LIVE_REACTION_ABUSE_CODE`)。
 *
 * 画面のボタンは間隔を守るので、普通に使って数が溜まることは無い (受け付けを切った
 * 瞬間と押した瞬間が重なった 1 回くらい)。溜まるのは画面を通さずに送り続けている接続で、
 * 1 通ごとに受信の課金 (20 通で 1 リクエスト) と DO の起床がかかる。
 */
export const REACTION_MAX_STRIKES = 10;

/** 作品 1 つぶんの、配った数の窓 (1 秒)。 */
export interface ChannelWindow {
  readonly startedAt: number;
  readonly count: number;
}

/** 接続 1 本ぶんの、捨てられた数の窓。 */
export interface StrikeWindow {
  readonly startedAt: number;
  readonly count: number;
}

export interface ReactionInput {
  /** 今この作品は受け付けているか (ライブ中かつ作者がオンにしている)。 */
  readonly accepting: boolean;
  /** 送ってきた接続の送り主。null は送れない接続 (未ログイン・作者本人・作者の接続)。 */
  readonly sender: ReactionSender | null;
  /** その送り主が最後に通った時刻。無ければ undefined。 */
  readonly lastSentAt: number | undefined;
  /** 作品の配った数の窓。まだ無ければ null。 */
  readonly channel: ChannelWindow | null;
  readonly now: number;
}

export type ReactionDecision =
  /** 通して配る。窓を進めた値を持ち帰る。 */
  | { readonly kind: "relay"; readonly channel: ChannelWindow }
  /**
   * 黙って捨てる。`strike` は送り手の落ち度か (送れない接続から来た・受け付けていない・
   * 間隔を守っていない)。作品全体の上限で捨てたときは落ち度ではない。
   */
  | { readonly kind: "drop"; readonly strike: boolean };

/**
 * 届いたリアクションを通すか決める。
 *
 * 順番に意味がある。送れない・受け付けていない・間隔を守っていないものは送り手の
 * 落ち度として数える。それを通ったものだけを作品全体の上限に掛け、そこで捨てた分は
 * 数えない。**間隔の起点は通ったときだけ進める** — 捨てた分で進めると、送り続ける
 * 限りいつまでも通らなくなり、普通の速さに戻った人まで巻き込む。
 */
export function decideReaction(input: ReactionInput): ReactionDecision {
  if (input.sender === null || !input.accepting) {
    return { kind: "drop", strike: true };
  }
  if (
    input.lastSentAt !== undefined &&
    input.now - input.lastSentAt < REACTION_INTERVAL_MS
  ) {
    return { kind: "drop", strike: true };
  }

  const fresh =
    input.channel === null || input.now - input.channel.startedAt >= 1000;
  const channel: ChannelWindow = fresh
    ? { startedAt: input.now, count: 0 }
    : (input.channel ?? { startedAt: input.now, count: 0 });
  if (channel.count >= CHANNEL_REACTIONS_PER_SECOND) {
    return { kind: "drop", strike: false };
  }
  return {
    kind: "relay",
    channel: { startedAt: channel.startedAt, count: channel.count + 1 },
  };
}

/**
 * 捨てた 1 回を数える。返すのは数えた後の窓と、閉じるべきか。
 *
 * 窓は最初に数えた時刻から `REACTION_STRIKE_WINDOW_MS`。過ぎていれば数え直す。
 */
export function recordStrike(
  strikes: StrikeWindow | undefined,
  now: number
): { readonly strikes: StrikeWindow; readonly close: boolean } {
  const next: StrikeWindow =
    strikes === undefined ||
    now - strikes.startedAt >= REACTION_STRIKE_WINDOW_MS
      ? { startedAt: now, count: 1 }
      : { startedAt: strikes.startedAt, count: strikes.count + 1 };
  return { strikes: next, close: next.count >= REACTION_MAX_STRIKES };
}

/**
 * 画面に出すアバターの URL。出せなければ null (アイコンなしで名前だけ出す)。
 *
 * 値は GitHub から受け取って D1 に持っているもので、閲覧者が書き換えられるものでは
 * ない。それでも `<img src>` に入れる前に https と画像の data URL だけに絞る
 * (E2E の偽 GitHub は外へ出ないよう data URL を返す)。
 */
export function safeAvatarUrl(url: string | null): string | null {
  if (url === null) return null;
  if (url.startsWith("data:image/")) return url;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
