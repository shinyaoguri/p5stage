/**
 * 開いている画面の版と配信中の版を照合し続ける (#843 / ADR 0128)。
 *
 * 判断は `lib/site/revision-check.ts` の純ロジックが持つ。ここは時刻・表示状態・問い合わせを
 * つなぐだけ。表示中に時刻が来たら引き、隠れている間は引かず、表示に戻ったときやフォーカスを
 * 得たときに時刻が過ぎていれば引く。知らせ方は操作列の「更新」の札 (ADR 0129 —
 * `update-notice.ts`) が結ぶ。
 */

import {
  REVISION_PATH,
  initialRevisionCheck,
  isCheckDue,
  observeRevision,
  parseServedRevision,
  type RevisionObservation,
} from "../../lib/site/revision-check";

export interface RevisionWatchDeps {
  readonly fetch: (url: string) => Promise<Response>;
  readonly now: () => number;
  readonly visible: () => boolean;
  /** 表示状態の変化・フォーカスで呼ぶ関数を登録する。 */
  readonly onWake: (wake: () => void) => void;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

function browserDeps(): RevisionWatchDeps {
  return {
    fetch: (url) => fetch(url, { credentials: "omit" }),
    now: () => Date.now(),
    visible: () => document.visibilityState === "visible",
    onWake: (wake) => {
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("focus", wake);
    },
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  };
}

async function observe(deps: RevisionWatchDeps, url: string) {
  try {
    const response = await deps.fetch(url);
    if (!response.ok) return { ok: false } satisfies RevisionObservation;
    const sha = parseServedRevision(await response.json());
    return sha
      ? ({ ok: true, sha } satisfies RevisionObservation)
      : ({ ok: false } satisfies RevisionObservation);
  } catch {
    // 回線が無い・応答が JSON でない。間隔を延ばして次に引く。
    return { ok: false } satisfies RevisionObservation;
  }
}

/**
 * 照合を始める。`built` が正しい SHA でなければ何もしない。新しい版を確かめたら
 * `onUpdate` をその版ごとに 1 度だけ呼ぶ。
 */
export function watchRevision(
  built: string | null,
  onUpdate: (served: string) => void,
  options: { url?: string; deps?: RevisionWatchDeps } = {}
): void {
  const deps = options.deps ?? browserDeps();
  const url = options.url ?? REVISION_PATH;
  let state = initialRevisionCheck(built, deps.now());
  if (state.built === null) return;
  let checking = false;
  let timer: unknown;

  const schedule = () => {
    if (timer !== undefined) deps.clearTimeout(timer);
    timer = deps.setTimeout(tick, Math.max(0, state.nextAt - deps.now()));
  };

  const tick = () => {
    timer = undefined;
    if (checking) return;
    if (!isCheckDue(state, deps.now(), deps.visible())) {
      // 隠れている間は次の時刻を置かず、表示に戻るのを待つ。
      if (deps.visible()) schedule();
      return;
    }
    checking = true;
    // 次の時刻は引き始めた時刻から数える。応答を待つ間に時刻が進んでも (端末の休止・E2E の
    // 時計の早送り)、間隔が応答の届いた時刻からさらに延びることはない (#868)。
    const startedAt = deps.now();
    void observe(deps, url).then((observation) => {
      const result = observeRevision(state, observation, startedAt);
      state = result.state;
      checking = false;
      if (result.notify) onUpdate(result.notify);
      schedule();
    });
  };

  deps.onWake(tick);
  schedule();
}
