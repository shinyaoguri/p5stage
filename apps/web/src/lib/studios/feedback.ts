/**
 * スタジオに出した行への感想 (#535 / ADR 0120) の純ロジック。
 *
 * D1 にも DOM にも触らない (`feedback-store.ts` が読み書きする)。誰が読めて・書けて・消せて・
 * 通報できるかをここで決め、ページと API はここの答えに従うだけにする。**見える範囲の規則は
 * 書き足さない** — 行を見られるか (`isEntryShown`) と準備中のコレクション (`visibleCollections`
 * と同じ規則) をそのまま使う。
 */

import type { Locale } from "../i18n/locale";
import { submitMessages } from "../i18n/submit";
import { isEntryShown, type ShownEntry } from "./access";
import type { StudioRole } from "./studio";

/** 本文の上限 (コードポイント)。 */
export const FEEDBACK_MAX_LENGTH = 1000;

/** ダイアログが一度に読む感想の数 (新しいほうから。並べるのは古い順)。 */
export const FEEDBACK_LIST_LIMIT = 200;

/**
 * 感想の API の本文 `{ body }` を読む (決定 2)。前後の空白を落とし、改行は `\n` にそろえる。
 * 読めなければ利用者に見せる理由を返す。
 */
export function parseFeedbackInput(
  input: unknown
): { ok: true; body: string } | { ok: false; message: string } {
  if (typeof input !== "object" || input === null) {
    return { ok: false, message: "感想を読めませんでした" };
  }
  const { body } = input as { body?: unknown };
  if (typeof body !== "string") {
    return { ok: false, message: "感想を読めませんでした" };
  }
  const normalized = body.replace(/\r\n?/g, "\n").trim();
  if (normalized === "") {
    return { ok: false, message: "感想を書いてください" };
  }
  // 数えるのはコードポイント (表の CHECK の length() と同じ。画面の maxlength はこれより厳しい)。
  if ([...normalized].length > FEEDBACK_MAX_LENGTH) {
    return {
      ok: false,
      message: `感想は ${String(FEEDBACK_MAX_LENGTH)} 文字までです`,
    };
  }
  return { ok: true, body: normalized };
}

/** 感想を読み書きできるかの判断に要る、出した行とスタジオの状態。 */
export interface FeedbackScope {
  /** 見ている人の立場。所属していなければ null。 */
  readonly role: StudioRole | null;
  readonly viewerId: number;
  /** 受付を閉じた時刻。閉じていなければ null。 */
  readonly archivedAt: number | null;
  /** 出し先のコレクションが準備中か (主催にだけ見える)。 */
  readonly collectionDraft: boolean;
  /** 出し先のコレクションが主催だけのコレクションか (ADR 0055)。 */
  readonly hostsOnly: boolean;
  /** 出した行。 */
  readonly entry: ShownEntry;
}

export interface FeedbackAccess {
  /** 一覧を読める (件数を見られる)。 */
  readonly read: boolean;
  /** 新しく書ける。 */
  readonly write: boolean;
}

const NO_ACCESS: FeedbackAccess = { read: false, write: false };

/**
 * 感想を読み書きできるか (決定 3)。
 *
 * - 読めるのは、所属者で、かつその行をページで見られる人。外に開いたスタジオでも非所属者には
 *   読ませない (件数も見せない)
 * - 書けるのは、読める人で、スタジオが受付を閉じていないとき
 */
export function feedbackAccess(scope: FeedbackScope): FeedbackAccess {
  if (scope.role === null) return NO_ACCESS;
  if (scope.collectionDraft && scope.role !== "host") return NO_ACCESS;
  if (!isEntryShown(scope.role, scope.viewerId, scope.hostsOnly, scope.entry)) {
    return NO_ACCESS;
  }
  return { read: true, write: scope.archivedAt === null };
}

/**
 * 感想を消せるか (決定 5)。読める人のうち、主催 (共同主催を含む) と書いた本人。
 * 受付を閉じたスタジオでも消せる。
 */
export function canDeleteFeedback(
  access: FeedbackAccess,
  role: StudioRole | null,
  viewerId: number,
  authorId: number
): boolean {
  return access.read && (role === "host" || authorId === viewerId);
}

/** 感想を通報できるか (決定 6)。読める人のうち、書いた本人以外 (主催も通報できる)。 */
export function canReportFeedback(
  access: FeedbackAccess,
  viewerId: number,
  authorId: number
): boolean {
  return access.read && authorId !== viewerId;
}

/**
 * 処分中 (`pending` / `hidden`) の感想を見せるか (決定 6)。書いた本人にだけ見せる。
 * 処分していない感想は読める人の全員に見せる。
 */
export function isFeedbackShown(
  held: boolean,
  viewerId: number,
  authorId: number
): boolean {
  return !held || authorId === viewerId;
}

/** カードの「感想」ボタンの文言。件数を添える (ページと、書いた後のダイアログが使う)。 */
export function feedbackButtonLabel(
  count: number,
  locale: Locale = "ja"
): string {
  const t = submitMessages(locale);
  return count === 0 ? t.feedbackWrite : t.feedbackCount(count);
}

/** 一覧の 1 件 (API が返し、ダイアログが描く形)。 */
export interface FeedbackItem {
  readonly id: string;
  readonly body: string;
  readonly authorLogin: string;
  readonly authorAvatarUrl: string | null;
  /** 書いた人の呼び方 (スタジオの中の名前 — `memberLabel`)。 */
  readonly authorLabel: string;
  readonly createdAt: number;
  /**
   * 書いた時点の版のページ。今の版と同じ・コードを伏せた行なら null (ADR 0120 決定 4)。
   */
  readonly revisionPath: string | null;
  /** 見ている人が書いた感想か。 */
  readonly own: boolean;
  readonly deletable: boolean;
  readonly reportable: boolean;
  /** 処分中 (書いた本人にだけ返る)。 */
  readonly held: boolean;
}

/** 一覧の API の応答。 */
export interface FeedbackList {
  readonly items: readonly FeedbackItem[];
  readonly canWrite: boolean;
}
