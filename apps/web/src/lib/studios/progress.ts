/**
 * コレクションの進み具合 (#275 / ADR 0057)。主催が、出された作品の版を時系列で辿る。
 *
 * D1 にも DOM にも触らない純ロジック。版の列は `gist_revisions` (ADR 0016) から、
 * 出した版は `studio_entries` から来る。`studio_entries` は出し直しで上書きされるので、
 * 「出した」の目印を付けられるのは**最後に出した版だけ**になる (過去に出した版の
 * 履歴は残っていない)。
 */

import type { RevisionEntry } from "../sketches/revision-log";
import { isAfterDeadline } from "./access";

/** 1 作品について並べる版の数。作者は実行のたびに保存するので、版はすぐ増える。 */
export const PROGRESS_REVISION_LIMIT = 30;

/** 進み具合の 1 行 (版 1 つ)。 */
export interface ProgressRevision {
  readonly revision: string;
  /** p5stage がコピーを持った時刻 (ADR 0016)。 */
  readonly createdAt: number;
  /** 最後に出した版か。 */
  readonly submitted: boolean;
  /** 締切より後にできた版か。締切ちょうどは間に合った扱い (`isAfterDeadline`)。 */
  readonly afterDeadline: boolean;
  /** 出した後に保存し直した版か。 */
  readonly afterSubmit: boolean;
  /** 直前の版。差分のリンクに使う。いちばん古い版は null。 */
  readonly previous: string | null;
}

export interface ProgressTimeline {
  /** 古い順。最大 `PROGRESS_REVISION_LIMIT`。 */
  readonly revisions: readonly ProgressRevision[];
  /**
   * 締切の線を、`revisions` のどの行の手前に引くか。末尾 (`revisions.length`) なら
   * すべて間に合っている。締切が無ければ null。
   */
  readonly deadlineIndex: number | null;
  /** 並べた範囲より古い版がある。 */
  readonly truncated: boolean;
  /** いちばん新しい版。版が 1 つも無ければ null。 */
  readonly latest: string | null;
  /** 出した版が並べた範囲にあるか。無ければ、範囲より古いか台帳に無い。 */
  readonly submittedShown: boolean;
}

/**
 * 版の列 (順は問わない) から、進み具合の時系列を組む。
 *
 * 並べるのは新しい方から `limit` 個。直前の版を引けるよう、呼び出し側は 1 つ余分に
 * 渡してよい (いちばん古い行の `previous` に使う)。
 */
export function progressTimeline(
  revisions: readonly RevisionEntry[],
  entry: { readonly addedRevision: string; readonly addedAt: number },
  deadlineAt: number | null,
  limit: number = PROGRESS_REVISION_LIMIT
): ProgressTimeline {
  // 同じ時刻の版は、渡された順の逆 (台帳は新しい順で来る) にならないよう版の名前で決める。
  const ordered = [...revisions].sort(
    (a, b) => a.createdAt - b.createdAt || a.revision.localeCompare(b.revision)
  );
  const start = Math.max(0, ordered.length - limit);
  const shown: ProgressRevision[] = [];
  for (let index = start; index < ordered.length; index += 1) {
    const current = ordered[index];
    if (current === undefined) continue;
    shown.push({
      revision: current.revision,
      createdAt: current.createdAt,
      submitted: current.revision === entry.addedRevision,
      afterDeadline: isAfterDeadline(current.createdAt, deadlineAt),
      afterSubmit: current.createdAt > entry.addedAt,
      previous: ordered[index - 1]?.revision ?? null,
    });
  }

  let deadlineIndex: number | null = null;
  if (deadlineAt !== null) {
    const firstLate = shown.findIndex((row) => row.afterDeadline);
    deadlineIndex = firstLate === -1 ? shown.length : firstLate;
  }

  return {
    revisions: shown,
    deadlineIndex,
    truncated: start > 0,
    latest: ordered.at(-1)?.revision ?? null,
    submittedShown: shown.some((row) => row.submitted),
  };
}
