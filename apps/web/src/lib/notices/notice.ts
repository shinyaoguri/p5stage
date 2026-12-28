/** お知らせの形と、出す期間・未読・並びの規則 (#1558 / ADR 0444)。D1 にも DOM にも触らない。 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** さかのぼって出す期間。 */
export const NOTICE_WINDOW_MS = 30 * DAY;

/** 締切のどれだけ前から知らせるか。 */
export const DEADLINE_LEAD_MS = DAY;

/** 同じ人がライブを始め直しても、見てからこの間は新しい知らせにしない。 */
export const LIVE_REGROUP_MS = 10 * MINUTE;

/** 一度に返す数。 */
export const NOTICE_LIMIT = 30;

export type NoticeKind =
  /** フォロー中の人が、公開作品でライブ中。 */
  | "live"
  /** 締切が近く、まだ出していない。 */
  | "deadline"
  /** 新しいコレクションが見えるようになった。 */
  | "collection"
  /** 主催に: メンバーが作品を出した。 */
  | "entries";

export interface Notice {
  readonly kind: NoticeKind;
  /** できごとの時刻。締切の知らせでは、知らせ始めた時刻。 */
  readonly at: number;
  readonly unread: boolean;
  /** 行き先。言語の頭 (`/ja`) は付けない。 */
  readonly href: string;
  /** 作品かコレクションの題。 */
  readonly title: string;
  /** 作者のユーザー名か、スタジオの題。 */
  readonly from: string;
  readonly avatarUrl: string | null;
  readonly imageUrl: string | null;
  /** 締切の知らせの、締切。 */
  readonly deadlineAt: number | null;
  /** 主催への知らせの、まだ見ていない作品の数。 */
  readonly fresh: number;
}

/** ライブの知らせが未読か。`seenAt` は、この人のライブを最後に見た時刻 (無ければ 0)。 */
export function isLiveUnread(liveSince: number, seenAt: number): boolean {
  return seenAt === 0 || liveSince > seenAt + LIVE_REGROUP_MS;
}

/** メンバーから見たコレクションの、知らせに要るところ。 */
export interface MemberCollection {
  readonly joinedAt: number;
  readonly shownAt: number | null;
  readonly opensAt: number | null;
  readonly deadlineAt: number | null;
  readonly entered: boolean;
}

/**
 * メンバーへの、そのコレクションの知らせ。1 つのコレクションにつき 1 件までで、締切が近ければ
 * 「新しい」より締切を出す。参加する前のできごとは知らせない。
 */
export function memberNotice(
  collection: MemberCollection,
  now: number
): { readonly kind: "deadline" | "collection"; readonly at: number } | null {
  const { joinedAt, shownAt, opensAt, deadlineAt, entered } = collection;
  if (
    !entered &&
    deadlineAt !== null &&
    deadlineAt > now &&
    deadlineAt - DEADLINE_LEAD_MS <= now &&
    (opensAt === null || opensAt <= now)
  ) {
    const at = Math.max(
      deadlineAt - DEADLINE_LEAD_MS,
      shownAt ?? 0,
      opensAt ?? 0,
      joinedAt
    );
    return { kind: "deadline", at };
  }
  if (
    shownAt !== null &&
    shownAt > joinedAt &&
    shownAt > now - NOTICE_WINDOW_MS
  )
    return { kind: "collection", at: shownAt };
  return null;
}

/** 並び。間に合わせたいもの (ライブ、締切の近い順) が先、残りは新しい順。 */
export function sortNotices(notices: readonly Notice[]): Notice[] {
  const rank = ({ kind }: Notice): number =>
    kind === "live" ? 0 : kind === "deadline" ? 1 : 2;
  return [...notices]
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.deadlineAt ?? 0) - (b.deadlineAt ?? 0) ||
        b.at - a.at ||
        a.href.localeCompare(b.href)
    )
    .slice(0, NOTICE_LIMIT);
}
