/**
 * 訪問を、この端末のタブの間で共有する (#1342 / ADR 0815 決定 5)。区切りの判定は `lib/stats/visit.ts`。
 */

import { isResearchLogId, newResearchLogId } from "@p5stage/shared";

import type { VisitStore } from "../../lib/stats/log-recorder";
import {
  RESEARCH_VISIT_STORAGE_KEY as KEY,
  parseVisit,
  visitContinues,
  type Visit,
} from "../../lib/stats/visit";

function read(): Visit | null {
  try {
    return parseVisit(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

function write(visit: Visit): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(visit));
  } catch {
    // 書けなければ次の `touch` が「捨てられた」と読み、記録をやめる。
  }
}

/** 覚えている訪問を捨てる。ログアウト・別の人へ引き継がないため。 */
export function discardVisit(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // 消せなくても、別の人の訪問への書き込みは研究用の Worker が断る。
  }
}

async function start(now: number): Promise<Visit | null> {
  const response = await fetch("/api/research/visits", { method: "POST" });
  if (!response.ok) return null;
  const { visit } = (await response.json()) as { visit?: unknown };
  if (!isResearchLogId(visit)) return null;
  return { id: visit, startedAt: now, seenAt: now };
}

/** 2 つのタブが同時に開いても、訪問を 2 つ始めない。 */
function exclusively<T>(run: () => Promise<T>): Promise<T> {
  // `locks` の無い古いブラウザでは、まれに訪問が 2 つに分かれるだけ。
  const locks = (navigator as { locks?: LockManager }).locks;
  return locks === undefined ? run() : locks.request(KEY, run);
}

export const visits: VisitStore = {
  acquire: (now) =>
    exclusively(async () => {
      const current = read();
      const visit =
        current !== null && visitContinues(current, now)
          ? { ...current, seenAt: now }
          : await start(now);
      if (visit !== null) write(visit);
      return visit;
    }),
  touch(visit, now) {
    const current = read();
    if (current === null) return "gone";
    if (current.id !== visit.id || !visitContinues(current, now)) return "over";
    write({ ...current, seenAt: now });
    return "same";
  },
  discard(visit) {
    if (read()?.id === visit.id) discardVisit();
  },
};

const TAB_KEY = "p5stage:research-tab";

/**
 * タブの ID。同じ訪問の間だけ、同じタブのページで同じ値になる。
 *
 * 開いている間は `sessionStorage` から取り出しておき、離れるときに戻す。タブを複製すると
 * `sessionStorage` も写るので、置いたままにすると 2 つのタブが同じ ID になる。
 */
export function tabIds(): (visit: string) => string {
  let held: { visit: string; tab: string } | null = null;
  const take = (): void => {
    try {
      const [visit, tab] = (window.sessionStorage.getItem(TAB_KEY) ?? "").split(
        ":"
      );
      window.sessionStorage.removeItem(TAB_KEY);
      if (isResearchLogId(visit) && isResearchLogId(tab)) held = { visit, tab };
    } catch {
      // 読めなければ新しいタブとして扱う。
    }
  };
  take();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) take();
  });
  window.addEventListener("pagehide", () => {
    if (held === null) return;
    try {
      window.sessionStorage.setItem(TAB_KEY, `${held.visit}:${held.tab}`);
    } catch {
      // 次のページが新しいタブに見えるだけ。
    }
  });
  return (visit) => {
    if (held?.visit !== visit) held = { visit, tab: newResearchLogId() };
    return held.tab;
  };
}
