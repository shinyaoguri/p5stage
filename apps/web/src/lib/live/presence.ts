/**
 * ライブ中かどうかの判断 (#205 / ADR 0037)。
 *
 * 作者がエディタで作品を開いている間は、作者として同期チャネルに繋ぐ (**在席**)。
 * 「ライブ」はその上で**作者が「ライブを始める」を選んでいる間** (#691 / ADR 0108 が
 * ADR 0037 決定 1 の自動開始を覆した)。ここには D1 にも Durable Object にも触らない純ロジックだけを置く
 * (`assets/gc-plan.ts` と同じ切り方)。本体 (`channel.ts`) は実物の WebSocket と alarm で
 * しか動かず、境界を実地で試すには**回線を抜いて分単位で待つ**しかないので、
 * 「誰を作者として数え、いつ失効させ、D1 に何を書くか」をここへ出して単体テストで固定する。
 */

import type { LiveScope } from "./message";
import type { Sketch } from "../sketches/sketch";
import type { StudioTie } from "../studios/live-tie";

/** 接続の状態。エディタはこれを `data-broadcast` に出す。 */
export type AuthorPresenceState =
  /** 繋ぐ作品が無い (未保存・凍結)。ライブの状態としては「ライブを選んでいない」も含む (`liveView`)。 */
  | "off"
  /** 繋ぎにいっている (最初の接続・切れた後の待ち)。 */
  | "connecting"
  /** 繋がっている。 */
  | "connected"
  /** 断られた (在席できない作品・混雑)。作品の状態が変わるまで繋ぎにいかない。 */
  | "refused";

/**
 * 作者の接続に付けるタグ (`acceptWebSocket(ws, [AUTHOR_TAG])`)。
 *
 * Durable Object は閲覧者と作者を**このタグだけ**で区別する。hibernate をまたいで
 * 残るので、インスタンス変数に作者の集合を持たずに済む (ADR 0017 の「状態を持たない」)。
 */
export const AUTHOR_TAG = "author";

/**
 * Worker が Durable Object へ作者の接続を渡すときの宛先。
 *
 * DO は**パスがこれと完全に一致する要求だけ**を作者として受ける。閲覧者のエンドポイント
 * (`/api/sketches/<id>/live`) は宛先を `VIEWER_CHANNEL_URL` (`reactions.ts`) へ作り
 * 直して渡すので、そのパスがこれになることは無い — 外から来た値 (ヘッダ・クエリ) では
 * 作者を名乗れない。
 * 所有者の確認は、この宛先へ書き換える側 (`live/author.ts`) が済ませている。
 */
export const AUTHOR_CHANNEL_URL = "https://sketch-channel.internal/author";

/**
 * 作者の接続を DO へ渡す宛先 (#859)。作者がこのタブで「この回はスタジオに見せない」を選んで
 * いれば、繋いだ時点でそれを載せる — 繋いでから要求を送るまでの間に、自動の回が一瞬立って
 * 所属者に知らせが流れることを避ける。載せるのは所有者を確かめた後の Worker (`live/author.ts`)。
 */
export function authorChannelUrl(
  studioShareOff: boolean,
  liveFrameOff = false,
  release?: AuthorRelease
): string {
  const url = new URL(AUTHOR_CHANNEL_URL);
  if (studioShareOff) url.searchParams.set("studioShare", "off");
  if (liveFrameOff) url.searchParams.set("liveFrame", "off");
  if (release !== undefined) {
    url.searchParams.set("user", String(release.userId));
    if (!release.mayLive) url.searchParams.set("live", "off");
    if (!release.mayStudioLive) url.searchParams.set("studioLive", "off");
    if (release.environment !== undefined) {
      url.searchParams.set("environment", release.environment);
    }
  }
  return url.href;
}

/** 繋いだ作者と、その時点の公開の段階でライブを始めてよいか (#1182)。 */
export interface AuthorRelease {
  readonly userId: number;
  /** 外へのライブを始めてよいか。 */
  readonly mayLive: boolean;
  /** スタジオの所属者に見せてよいか (選んだ回・自動の回・作業中の画像)。 */
  readonly mayStudioLive: boolean;
  /** 判定した Worker の環境 (`release.ts` の `judgingEnvironment`)。 */
  readonly environment?: string;
}

/** 宛先・覚え書きから、判定した環境の欄を読む。無い・読めない値なら欄ごと持たない。 */
export function readEnvironment(value: unknown): { environment?: string } {
  return typeof value === "string" && value !== ""
    ? { environment: value }
    : {};
}

/**
 * 作者の接続の宛先から {@link AuthorRelease} を読む。宛先は Worker が作り直すので、外から来た
 * クエリはここへ届かない。利用者が読めなければ null (DO は再判定できないので、始めさせない)。
 */
export function readAuthorReleaseFrom(url: string): AuthorRelease | null {
  if (!URL.canParse(url)) return null;
  const query = new URL(url).searchParams;
  const userId = Number(query.get("user"));
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return {
    userId,
    mayLive: query.get("live") !== "off",
    mayStudioLive: query.get("studioLive") !== "off",
    ...readEnvironment(query.get("environment")),
  };
}

/**
 * 作者の接続の宛先・作者のエディタが繋ぐ URL から「作業中の画像を撮らない」(#919) を読む。
 * 繋ぎ直した直後の、要求を送るまでの間に別のタブの画像が受け取られないように。
 */
export function readLiveFrameOffFrom(url: string): boolean {
  try {
    return new URL(url).searchParams.get("liveFrame") === "off";
  } catch {
    return false;
  }
}

/** 作者の接続の宛先・作者のエディタが繋ぐ URL から「この回はスタジオに見せない」を読む。 */
export function readStudioShareOffFrom(url: string): boolean {
  try {
    return new URL(url).searchParams.get("studioShare") === "off";
  } catch {
    return false;
  }
}

/** その要求は作者の接続か (Worker が上の宛先へ書き換えたものか)。 */
export function isAuthorChannelRequest(url: string): boolean {
  try {
    return new URL(url).pathname === new URL(AUTHOR_CHANNEL_URL).pathname;
  } catch {
    return false;
  }
}

/**
 * 1 作品あたりの同時購読数の上限 (閲覧者)。
 *
 * 超えても**閲覧そのものは壊さない** — 作品ページは普通に見えて、追従だけしない。
 * 上限を設けるのは、1 つの作品がバズったときの挙動を自分で決めておくため
 * (Cloudflare 側の限界に当たって何が起きるかは、こちらから見えない)。
 *
 * 作者の接続はここに数えない (`MAX_AUTHOR_CONNECTIONS`)。閲覧者数の表示
 * (`viewers.ts`) もこれで頭打ちになる — 超えた閲覧者は繋いだ直後に閉じられ、数えられない。
 */
export const MAX_SUBSCRIBERS = 1000;

/**
 * 1 作品に同時に繋げる作者の接続数。
 *
 * 同じ作者が複数のタブ・端末で開くのは普通に起きる (最後の 1 本が切れるまでライブ中)。
 * 上限は**閲覧者の枠 (`MAX_SUBSCRIBERS`) と別に数える** — 閲覧者で枠が埋まった
 * 作品こそ、作者が繋げなくなっては困る。8 本を超えるのはタブの開きっぱなしで、
 * 超えた分は混雑として断る (既に繋いでいる分でライブは続く)。
 */
export const MAX_AUTHOR_CONNECTIONS = 8;

/**
 * 作者が生存確認を送る間隔の既定 (秒)。**時間を持つのはここ 1 か所。**
 *
 * 生存確認は `setWebSocketAutoResponse` が返すので、Durable Object は起きない
 * (ADR 0017)。失効の判定はその最終時刻 (`getWebSocketAutoResponseTimestamp`) を見る。
 *
 * 閲覧者 (45 秒) より短いのは、**この間隔がそのまま「回線が切れてから一覧から消える
 * まで」の長さを決める**ため (下の `presenceTiming`)。
 */
export const PRESENCE_PING_SECONDS = 30;

/**
 * 生存確認が何回ぶん途絶えたら失効とみなすか。
 *
 * 1 回の取りこぼしで倒さない。裏に回ったタブはタイマーが間引かれ (Chrome は
 * 1 分に 1 回まで)、30 秒の間隔が 60 秒に延びる。3 回ぶん (90 秒) あれば、
 * 間引かれた生きているタブを落とさない。
 */
export const PRESENCE_STALE_PINGS = 3;

/**
 * 失効を見に起きる間隔が、生存確認の何回ぶんか。
 *
 * 起きるたびに alarm の起床 1 回 (request 1 つ・DO の行の書き込み 1 つ) と D1 の
 * 読み取り 1 回がかかる。**作者がいる作品でしか起きない**が、短くすればその分だけ
 * 増える。2 回ぶん (60 秒) なら、回線が切れてから失効までは 90〜150 秒。
 */
export const PRESENCE_SWEEP_PINGS = 2;

/**
 * 編集の回を区切る、保存の無い時間の既定 (分 — #679 / ADR 0108 決定 1)。**仮の値で、
 * 時間を持つのはここ 1 か所。** 作者がエディタを開いたままでも、これだけ保存が無ければ
 * その回の版を作者以外にも見せる (作品の顔を進める)。
 *
 * 短くすると考え中の手の止まりで途中の版が出てしまい、長くすると開きっぱなしの
 * エディタの裏で顔がいつまでも古い。作者の接続が切れたときの区切り (90〜150 秒) とは
 * 別の、開いたまま離れた場合の上限。
 */
export const EDIT_SEAL_IDLE_MINUTES = 30;

/**
 * 設定値 (秒) から、編集の回を区切る時間を導く。読めなければ既定 (30 分)。
 *
 * 設定 (`EDIT_SEAL_IDLE_SECONDS`) は **E2E が区切りの待ちを縮めるためだけ**にあり、
 * 本番の `wrangler.jsonc` には置かない (`LIVE_PRESENCE_PING_SECONDS` と同じ扱い)。
 * 0 以下・数でない値は書き損じなので既定へ戻す (0 を通すと保存のたびに区切る)。
 */
export function editSealIdleMs(seconds: string | undefined): number {
  const parsed =
    seconds === undefined || seconds.trim() === ""
      ? Number.NaN
      : Number(seconds);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * 1000)
    : EDIT_SEAL_IDLE_MINUTES * 60 * 1000;
}

export interface PresenceTiming {
  /** 作者 (エディタ) が生存確認を送る間隔。 */
  readonly pingMs: number;
  /** 最後に生きていると分かってから、これを超えたら失効。 */
  readonly staleMs: number;
  /** 作者がいる間、Durable Object が失効を見に起きる間隔。 */
  readonly sweepMs: number;
}

/**
 * 設定値 (秒) から、在席まわりの時間を導く。読めなければ既定 (30 秒)。
 *
 * 設定 (`LIVE_PRESENCE_PING_SECONDS`) は **E2E が失効の待ちを縮めるためだけ**にあり、
 * 本番の `wrangler.jsonc` には置かない (`THUMBNAIL_GC_GRACE_HOURS` と同じ扱い)。
 * 3 つの時間を別々に設定させないのは、**組で意味を持つ**ため — 失効のしきい値だけを
 * 縮めると、生きているエディタまで生存確認の合間に失効する。
 *
 * 0 以下・数でない値は書き損じなので既定へ戻す。0 を通すと、繋いだ瞬間に全員が
 * 失効して繋ぎ直しを繰り返す。
 */
export function presenceTiming(
  pingSeconds: string | undefined
): PresenceTiming {
  const parsed =
    pingSeconds === undefined || pingSeconds.trim() === ""
      ? Number.NaN
      : Number(pingSeconds);
  const seconds =
    Number.isFinite(parsed) && parsed > 0 ? parsed : PRESENCE_PING_SECONDS;
  const pingMs = Math.round(seconds * 1000);
  return {
    pingMs,
    staleMs: pingMs * PRESENCE_STALE_PINGS,
    sweepMs: pingMs * PRESENCE_SWEEP_PINGS,
  };
}

/**
 * 作者の接続に持たせる覚え書き (`serializeAttachment`)。hibernate をまたいで残る。
 *
 * 繋いだ時刻を持つ。**まだ一度も生存確認を送っていない接続**には自動応答の
 * 時刻が無いので、これが無いと「繋いだばかり」と「ずっと黙っている」を区別できない。
 *
 * リアクションを受け付けるか (作品ごとの設定 — #206 / ADR 0039) もここに持つ。
 * DO は hibernate でインスタンス変数を失うので、D1 から読んだ値を作者の接続に
 * 書き付けておく。書くのは突き合わせ (`#reconcileOnce`) で、作者が繋いだとき・
 * 受け付けを切り替えたとき・alarm の起床のたびに D1 の値で上書きされる。繋いだ直後
 * (まだ突き合わせていない) は持たない (= 受け付けていない)。
 */
export interface AuthorAttachment {
  readonly connectedAt: number;
  readonly liveReactions?: boolean;
  /**
   * この接続 (エディタのタブ) の作者が「ライブを始める」を選んでいるか (#691 / ADR 0108)。
   * 作者が送ってくる (`parseLiveRequest`)。繋いだ直後は持たない (= 選んでいない)。
   */
  readonly wantsLive?: boolean;
  /**
   * いまライブ中か。突き合わせ (`#reconcileOnce`) が D1 の結果で書く。閲覧者が繋いだとき・
   * リアクションを受けるときに、D1 を引かずに「ライブ中か」を答えるため。
   */
  readonly onAir?: boolean;
  /**
   * 作者が選んだライブの向き (#858 / ADR 0131)。`wantsLive` が真のときだけ意味を持つ。
   * 公開作品の外へのライブなら `public`、限定公開の作品をスタジオの所属者に見せるなら `studio`。
   */
  readonly liveScope?: LiveScope;
  /**
   * 突き合わせの結果、いまスタジオの所属者にだけ見せるライブ中か (#858)。作者が書くのではなく
   * DO が D1 から読み直して書く (`onAir` と同じ)。
   */
  readonly studioOnAir?: boolean;
  /**
   * いまのスタジオのライブが、コレクションの「作業中を見せ合う」で自動で立った回か (#859)。
   * `studioOnAir` が真のときだけ意味を持つ。DO が D1 から読み直して書く。
   */
  readonly studioAuto?: boolean;
  /**
   * このタブの作者が「この回はスタジオに見せない」を選んでいるか (#859)。作者が送ってくる
   * (`parseStudioShareRequest`)。繋いだ直後は持たない (= 止めていない)。
   */
  readonly studioShareOff?: boolean;
  /**
   * このタブの作者が「作業中の画像を撮らない」を選んでいるか (#919 / ADR 0144)。作者が送って
   * くる (`parseLiveFrameRequest`)。
   */
  readonly liveFrameOff?: boolean;
  /** このタブが隠れているか (#873)。Cast の窓があるときだけ作者が送ってくる (`followNotice`)。 */
  readonly hidden?: boolean;
  /**
   * 繋いだ作者の利用者 ID (#1182)。Worker が所有者と確かめた値。休眠中の接続はデプロイを越えて
   * 残る (ADR 0037) ので、公開の段階が戻ったかを DO が判定し直すのに要る。
   */
  readonly userId?: number;
  /**
   * 公開の段階が、外へのライブ・スタジオの所属者に見せることを許しているか (#1182)。**狭める
   * ほうにしか書き換えない** (段階が開いたら、繋ぎ直した接続から始められる)。この欄ができる前の
   * 接続は持たないので、許可として読む — 欄を足した版の反映だけで配信を切らないため。
   */
  readonly mayLive?: boolean;
  readonly mayStudioLive?: boolean;
  /**
   * 上の許可を判定した Worker の環境 (ADR 1214)。Beta から来た接続は、DO の動く本番の段階では
   * 判定し直さない (`release.ts` の `judgedHere`)。
   */
  readonly environment?: string;
}

/** 覚え書きを読む。形が違えば null (= 失効として扱われる)。 */
export function readAuthorAttachment(
  attachment: unknown
): AuthorAttachment | null {
  const connectedAt = readConnectedAt(attachment);
  if (connectedAt === null) return null;
  const value = attachment as Record<string, unknown>;
  return {
    connectedAt,
    liveReactions: value.liveReactions === true,
    wantsLive: value.wantsLive === true,
    onAir: value.onAir === true,
    liveScope: value.liveScope === "studio" ? "studio" : "public",
    studioOnAir: value.studioOnAir === true,
    studioAuto: value.studioAuto === true,
    studioShareOff: value.studioShareOff === true,
    liveFrameOff: value.liveFrameOff === true,
    hidden: value.hidden === true,
    ...(typeof value.userId === "number" ? { userId: value.userId } : {}),
    mayLive: value.mayLive !== false,
    mayStudioLive: value.mayStudioLive !== false,
    ...readEnvironment(value.environment),
  };
}

/**
 * 作業中だけの画像 (#919 / ADR 0144) を今受け取って置いておいてよいか。作者の接続の覚え書き
 * すべてから決める。**迷ったら見せない側に倒す。**
 *
 * - 作業中 (公開のライブかスタジオのライブ) であること。作者がいなければ偽
 * - どのタブも「作業中の画像を撮らない」を選んでいないこと。読めない覚え書きも止めたとみなす
 * - 「この回はスタジオに見せない」(#859) を選んだタブが無いこと。ただし**作者が自分で選んだ
 *   スタジオのライブ** (自動の回でない) の間は、作者がスタジオに見せると言い直しているので妨げない
 * - 公開の段階がスタジオの所属者に見せることを許していること (#1182)。画像を見るのは所属者だけなので、
 *   外へのライブが続いていても、スタジオの段階が戻れば受け取らない
 */
export function acceptsLiveFrames(attachments: readonly unknown[]): boolean {
  const authors = attachments.map(readAuthorAttachment);
  if (authors.some((author) => author === null || author.liveFrameOff)) {
    return false;
  }
  if (!authors.some((author) => author?.mayStudioLive)) return false;
  const chosenStudio = authors.some(
    (author) => author?.studioOnAir === true && author.studioAuto !== true
  );
  if (chosenStudio) return true;
  if (authors.some((author) => author?.studioShareOff === true)) return false;
  return authors.some(
    (author) => author?.onAir === true || author?.studioOnAir === true
  );
}

/**
 * 作者がその向きのライブを選んでいるか (#858)。読めなければ false (ライブにしない側に倒す)。
 * 向きの無い覚え書き (この欄ができる前) は `public` として読む。公開の段階が許していない向きは、
 * 選んでいても数えない (#1182)。
 */
export function readWantsLiveFor(
  attachment: unknown,
  scope: LiveScope
): boolean {
  const author = readAuthorAttachment(attachment);
  if (author?.wantsLive !== true || author.liveScope !== scope) return false;
  return scope === "public"
    ? author.mayLive === true
    : author.mayStudioLive === true;
}

/** 公開の段階が、スタジオの所属者に見せることを許しているか (#1182)。読めなければ false。 */
export function readMayStudioLive(attachment: unknown): boolean {
  return readAuthorAttachment(attachment)?.mayStudioLive === true;
}

/** 突き合わせの結果、いまスタジオの所属者にだけ見せるライブ中と書かれているか。 */
export function readStudioOnAir(attachment: unknown): boolean {
  return readAuthorAttachment(attachment)?.studioOnAir === true;
}

/** 突き合わせの結果、いまのスタジオのライブが自動で立った回と書かれているか (#859)。 */
export function readStudioAuto(attachment: unknown): boolean {
  const author = readAuthorAttachment(attachment);
  return author?.studioOnAir === true && author.studioAuto === true;
}

/**
 * そのタブの作者が「この回はスタジオに見せない」を選んでいるか (#859)。**読めなければ true**
 * (見せない側に倒す) — 覚え書きの形が崩れた接続を、止めていない作者として数えない。
 */
export function readStudioShareOff(attachment: unknown): boolean {
  const author = readAuthorAttachment(attachment);
  return author === null || author.studioShareOff === true;
}

/** 作者がライブを選んでいるか。読めなければ false (ライブにしない側に倒す)。 */
export function readWantsLive(attachment: unknown): boolean {
  return readAuthorAttachment(attachment)?.wantsLive === true;
}

/** 突き合わせの結果、いまライブ中と書かれているか。読めなければ false。 */
export function readOnAir(attachment: unknown): boolean {
  return readAuthorAttachment(attachment)?.onAir === true;
}

/** 覚え書きから繋いだ時刻を読む。読めなければ null (= 失効として扱われる)。 */
export function readConnectedAt(attachment: unknown): number | null {
  if (typeof attachment !== "object" || attachment === null) return null;
  const { connectedAt } = attachment as { connectedAt?: unknown };
  return typeof connectedAt === "number" && Number.isFinite(connectedAt)
    ? connectedAt
    : null;
}

/** 覚え書きから受け付けの設定を読む。読めなければ false (受け付けない側に倒す)。 */
export function readLiveReactions(attachment: unknown): boolean {
  if (typeof attachment !== "object" || attachment === null) return false;
  return (attachment as { liveReactions?: unknown }).liveReactions === true;
}

/**
 * その接続が最後に生きていると分かった時刻。
 *
 * 繋いだ時刻と、最後に生存確認へ自動応答した時刻の新しい方。どちらも分からなければ
 * 0 (= 必ず失効)。分からない接続を「生きている」に倒すと、失効させる手段が無くなる。
 */
export function lastSeenAt(
  connectedAt: number | null,
  autoResponseAt: number | null
): number {
  return Math.max(connectedAt ?? 0, autoResponseAt ?? 0);
}

/**
 * 失効したか。**しきい値ちょうどは、まだ生きている。**
 *
 * 時計が巻き戻って `now` の方が古くなった場合も生きている側に倒れる (差が負)。
 */
export function isAuthorStale(
  seenAt: number,
  now: number,
  staleMs: number
): boolean {
  return now - seenAt > staleMs;
}

/**
 * 作者の接続を、生きているものと失効したものに分ける。
 *
 * **1 本でも生きていれば作者はいる。** 同じ作者が複数のタブで開いているとき、
 * 1 つのタブの回線が切れても在席は終わらない — 終わるのは最後の 1 本が切れたとき。
 */
export function splitAuthors<T extends { readonly seenAt: number }>(
  authors: readonly T[],
  now: number,
  staleMs: number
): { readonly fresh: T[]; readonly stale: T[] } {
  const fresh: T[] = [];
  const stale: T[] = [];
  for (const author of authors) {
    (isAuthorStale(author.seenAt, now, staleMs) ? stale : fresh).push(author);
  }
  return { fresh, stale };
}

/** ライブにできるかの判断に要る作品の状態。 */
export type BroadcastSubject = Pick<
  Sketch,
  "visibility" | "currentRevision" | "gistDeletedAt"
>;

/**
 * ライブ中として出してよい作品か。**一覧に並べる条件と同じ 3 つ** (`listPublicSketches`)。
 *
 * - **公開であること。** 限定公開は URL の推測困難性が唯一の防御 (ADR 0011) なので、
 *   ライブ中でも一覧・棚に出さない。出さないものはフラグも立てない — 立てなければ、
 *   絞り忘れた問い合わせから漏れることも無い
 * - **書き出し済みであること。** 一度も保存していない作品は、開いても中身が出ない
 * - **凍結していないこと。** Gist が消えた作品はもう進まない (ADR 0026)
 *
 * SQL 側の同じ条件は `presence-store.ts` の `BROADCASTABLE_SQL`。片方だけ変えると、
 * ここで「出せる」と読んだ作品に立てる文が空振りする (立ちはしないので安全側)。
 */
export function canBroadcast(subject: BroadcastSubject): boolean {
  return (
    subject.visibility === "public" &&
    subject.currentRevision !== null &&
    subject.gistDeletedAt === null
  );
}

/**
 * 作者として在席できる作品か (#691 / ADR 0108)。**公開範囲を問わない。**
 *
 * 在席は「作者がエディタで開いている間」を知るためのもので、限定公開の作品でも要る
 * (編集の回の区切り — #679)。ライブにできるか (`canBroadcast`) はその上の条件。
 * 書き出していない作品・凍結した作品は進まないので在席も取らない。
 */
export function canAttend(
  subject: Pick<Sketch, "currentRevision" | "gistDeletedAt">
): boolean {
  return subject.currentRevision !== null && subject.gistDeletedAt === null;
}

/**
 * スタジオの所属者にだけ見せるライブにできる作品か (#858 / ADR 0131)。
 *
 * **限定公開であること**に加えて、書き出し済み・凍結していないこと (`canBroadcast` と同じ)。
 * 公開作品のライブは今までどおり外へのライブ (`live_since`) で、スタジオの棚にも出る
 * (ADR 0090)。スタジオに結び付いているか (ADR 0090 決定 2) はここでは見ない — D1 を引く
 * 判断なので、突き合わせ (`presence-store.ts`) が別に確かめる。
 *
 * SQL 側の同じ条件は `presence-store.ts` の `STUDIO_BROADCASTABLE_SQL`。
 */
export function canStudioBroadcast(subject: BroadcastSubject): boolean {
  return (
    subject.visibility === "unlisted" &&
    subject.currentRevision !== null &&
    subject.gistDeletedAt === null
  );
}

/**
 * コレクションの「作業中を見せ合う」で、スタジオの所属者に自動で見せられる作品か (#859 /
 * ADR 0131 決定 9)。**公開範囲を問わない** — 書き出し済み・凍結していないこと (`canAttend` と
 * 同じ)。公開作品でも立てるのはスタジオ向けの旗だけで、外へのライブ (`live_since`) にはしない。
 *
 * SQL 側の同じ条件は `presence-store.ts` の `STUDIO_SHAREABLE_SQL`。
 */
export function canStudioShare(subject: BroadcastSubject): boolean {
  return canAttend(subject);
}

/** スタジオのライブの判断に要る、D1 に今ある姿。 */
export interface StudioLiveSubject extends BroadcastSubject {
  readonly studioLiveSince: number | null;
  /** 旗がコレクションの設定で自動で立った回か (#859)。旗が立っていなければ意味を持たない。 */
  readonly studioLiveAuto: boolean;
  /** 公開のライブの旗。自動の回は公開のライブが立っていれば出さない (公開のライブが包む)。 */
  readonly liveSince: number | null;
}

/**
 * いまスタジオの所属者にだけ見せるライブ中か。旗が立っていて、作品がまだその回の条件を満たす
 * とき — 作者が選んだ回なら `canStudioBroadcast`、自動の回なら `canStudioShare` で公開のライブが
 * 立っていないこと。**誰に見せるかは呼ぶ側が別に確かめる** (`live-tie.ts` の `seesStudioLive`) —
 * ここが真でも、結び付いていない人には見せない。
 */
export function isStudioLive(subject: StudioLiveSubject): boolean {
  if (subject.studioLiveSince === null) return false;
  return subject.studioLiveAuto
    ? canStudioShare(subject) && subject.liveSince === null
    : canStudioBroadcast(subject);
}

/** スタジオのライブの判断の材料 (#858 / #859)。 */
export interface StudioLiveWish {
  /** 作者がスタジオ向けのライブを選んでいるか (段階 1)。 */
  readonly explicit: boolean;
  /** 作者が在席していて、どのタブも「この回はスタジオに見せない」を選んでいないか (段階 2)。 */
  readonly auto: boolean;
  /** 作者本人から見た結び付き (`live-tie.ts` の `studioTieFor`)。 */
  readonly tie: StudioTie;
  /** この突き合わせで公開のライブが立っているか。立っていれば自動の回は出さない。 */
  readonly publicLive: boolean;
}

/** スタジオのライブの次の一手。 */
export interface StudioLiveStep {
  /**
   * D1 に書くこと。`mode` は旗を立てたまま、自動の回かどうか (`studio_live_auto`) だけを
   * 書き換える (作者が選んだ回と自動の回が入れ替わった)。書かなくてよければ null。
   */
  readonly write: "start" | "end" | "mode" | null;
  /** この後、スタジオのライブ中か。 */
  readonly live: boolean;
  /** この後のスタジオのライブが自動の回か。`live` が偽なら false。 */
  readonly auto: boolean;
}

/**
 * スタジオのライブの次の一手 (#858 / #859 / ADR 0131)。`planLiveSince` と同じく今の状態だけで決まる。
 *
 * - **作者が選んだ回が先。** 選んでいて、作品がスタジオのライブにでき (`canStudioBroadcast` —
 *   限定公開)、作者に見える結び付きがあれば立てる。見せる相手は結び付いた所属者
 * - 選んだ回が無ければ、**自動の回**。作者が在席していて止めておらず、作者に見える「見せ合う」
 *   コレクションで結び付いていて、作品が `canStudioShare` を満たし、公開のライブが立っていなければ
 *   立てる。見せる相手は見せ合うコレクションで結び付いた所属者だけ
 */
export function planStudioLiveSince(
  subject: StudioLiveSubject | null,
  wish: StudioLiveWish
): StudioLiveStep {
  if (subject === null) return { write: null, live: false, auto: false };

  const explicit =
    wish.explicit && wish.tie.tied && canStudioBroadcast(subject);
  const auto =
    !explicit &&
    wish.auto &&
    wish.tie.shared &&
    !wish.publicLive &&
    canStudioShare(subject);
  if (explicit || auto) {
    const write =
      subject.studioLiveSince === null
        ? "start"
        : subject.studioLiveAuto !== auto
          ? "mode"
          : null;
    return { write, live: true, auto };
  }
  return {
    write: subject.studioLiveSince === null ? null : "end",
    live: false,
    auto: false,
  };
}

/** D1 に今ある姿。行が無い (消された・tombstone) なら null を渡す。 */
export interface LiveSubject extends BroadcastSubject {
  readonly liveSince: number | null;
}

/**
 * 「ライブ」の表示を出してよいか (一覧のカード・作品ページ)。
 *
 * フラグ (`live_since`) はライブにできる作品にしか立たない (`syncLiveSince` が立てる文に
 * 条件を持たせ、限定公開・凍結へ変える書き込みが同じ文で下ろす)。それでも**出す側でも
 * 同じ条件を見る** — 万一立ったまま残った行があっても、限定公開の作品に「ライブ」を
 * 出して入口へ誘うことはしない (ADR 0011)。
 */
export function showsLiveMark(subject: LiveSubject): boolean {
  return subject.liveSince !== null && canBroadcast(subject);
}

export interface LiveStep {
  /**
   * D1 に書くこと。書かなくてよければ null。
   *
   * **書くのは変わり目だけ。** 作者がいる間は周期的に呼ばれるが、既に立っている・
   * 既に下りているなら何も書かない (D1 の書き込みはライブの始まりと終わりの 2 回)。
   */
  readonly write: "start" | "end" | null;
  /** この後、作品はライブ中か。 */
  readonly live: boolean;
}

/**
 * ライブを選んでいる作者がいるか (`wanted`) と D1 の今の姿から、次の一手を決める。
 *
 * **作者がいるだけではライブにしない** (#691 / ADR 0108)。生きている作者の接続のどれかが
 * 「ライブを始める」を選んでいるときだけ立てる。
 *
 * 呼ばれるのは作者が繋いだとき・切れたとき・ライブを選び直したとき・Durable Object が
 * 失効を見に起きたとき。**どこから呼んでも同じ答えになる** (今の状態だけで決まる) ので、
 * 書き込みに失敗しても、途中で DO が入れ替わっても、次に呼ばれたときに正しい姿へ寄る。
 */
export function planLiveSince(
  subject: LiveSubject | null,
  wanted: boolean
): LiveStep {
  if (subject === null) return { write: null, live: false };

  const live = wanted && canBroadcast(subject);
  if (live) {
    return { write: subject.liveSince === null ? "start" : null, live };
  }
  return { write: subject.liveSince === null ? null : "end", live };
}
