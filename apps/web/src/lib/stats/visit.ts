/**
 * 訪問の区切り (#1342 / ADR 0815 決定 5)。
 *
 * 訪問は、どのタブでも対象が見えない時間が 30 分続くか、始まりから 24 時間で終わる。タブの間で
 * 共有するため、訪問の ID・始まり・最後に見えていた時刻を `localStorage` に置く。訪問が本人のもので
 * まだ使えるかの最後の判定は、研究用の Worker がする。
 */

import { VISIT_MAX_MS, isResearchLogId } from "@p5stage/shared";

/** `localStorage` のキー。ログアウトで消す。 */
export const RESEARCH_VISIT_STORAGE_KEY = "p5stage:research-visit";

/** 見えていない時間がこれだけ続いたら、次は別の訪問にする。 */
export const VISIT_IDLE_MS = 30 * 60 * 1000;

export interface Visit {
  readonly id: string;
  /** 始まり (epoch ミリ秒)。操作の経過時間の起点。この端末の外へは送らない。 */
  readonly startedAt: number;
  /** どれかのタブで、最後に対象が見えていた時刻。 */
  readonly seenAt: number;
}

export function parseVisit(raw: string | null): Visit | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof Visit, unknown>>;
    const { id, startedAt, seenAt } = value;
    if (!isResearchLogId(id)) return null;
    if (typeof startedAt !== "number" || typeof seenAt !== "number")
      return null;
    return { id, startedAt, seenAt };
  } catch {
    return null;
  }
}

/** まだ続いている訪問か。時計が戻っていたら続けない。 */
export function visitContinues(visit: Visit, now: number): boolean {
  return (
    now >= visit.startedAt &&
    now - visit.startedAt < VISIT_MAX_MS &&
    now - visit.seenAt < VISIT_IDLE_MS
  );
}
