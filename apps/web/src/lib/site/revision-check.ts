/**
 * 開いている画面をビルドした版と、いま配信中の版の照合 (#843 / #834、ADR 0128)。
 *
 * 版は ADR 0125 でフッターに出しているビルド時の `GITHUB_SHA` (`import.meta.env.P5STAGE_SHA`)。
 * 配信中の版は、配信中の Worker が自分のビルドに埋め込まれた同じ値を返す `/api/revision` で知る。
 * 日次のタグや main の先端は見ない (main に入っても本番に出ていないことがあり、同じ日の
 * 複数のデプロイを区別できない)。
 *
 * 通知を繰り返さないための決まり:
 * - 別の版を**続けて 2 回**見たときだけ通知する。段階的な配信などで古い版と新しい版が交互に
 *   返る揺れでは通知しない。1 回目を見たら、確かめる問い合わせを通常より早く入れる
 * - 一度通知した版では二度と通知しない (戻ってから再び同じ版になっても)
 * - 確認の失敗は通知せず、間隔を倍々に延ばす (上限あり)。失敗は版の観測を消さない
 * - 表示中 (`visibilityState === "visible"`) で時刻が来たときだけ引く
 *
 * DOM に依らない純ロジックだけを置く。通知の見せ方は操作列の「更新」の札 (#834 の案 A・ADR 0129)。
 */

/** 配信中の版を返す API のパス。 */
export const REVISION_PATH = "/api/revision";

/** 通常の問い合わせの間隔。 */
export const CHECK_INTERVAL_MS = 5 * 60 * 1000;
/**
 * 別の版を 1 回見た後、確かめるまでの間隔。応答はブラウザに 60 秒まで残る
 * (`REVISION_CACHE_CONTROL`) ので、それより長くする。
 */
export const CONFIRM_DELAY_MS = 2 * 60 * 1000;
/** 失敗が続いたときの間隔の上限。 */
export const MAX_BACKOFF_MS = 60 * 60 * 1000;

/**
 * `/api/revision` の Cache-Control。値はビルドに固定された定数で、誰に返しても同じ。
 * 同じブラウザの複数のタブ・共有キャッシュがまとめて答えられるよう公開で 60 秒残す。
 * 新しい版に気付くのが最大 60 秒遅れるだけで、照合の結果は変わらない。
 */
export const REVISION_CACHE_CONTROL = "public, max-age=60";

const SHA_PATTERN = /^[0-9a-f]{40}$/;

/** `/api/revision` が返す本文。正しい SHA が無い (手元の開発など) ときは `null`。 */
export function revisionBody(sha: string | null): { sha: string | null } {
  return { sha: sha && SHA_PATTERN.test(sha) ? sha : null };
}

/** `/api/revision` の本文から版を読む。形が違えば `null` (確認の失敗として扱う)。 */
export function parseServedRevision(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const sha = (body as { sha?: unknown }).sha;
  return typeof sha === "string" && SHA_PATTERN.test(sha) ? sha : null;
}

/** 1 回の問い合わせの結果。応答が無い・200 でない・形が違うときは `ok: false`。 */
export type RevisionObservation = { ok: true; sha: string } | { ok: false };

export interface RevisionCheckState {
  /** 画面をビルドした版。分からなければ照合しない。 */
  readonly built: string | null;
  /** 直前に見た、ビルドと違う版 (確かめ待ち)。 */
  readonly candidate: string | null;
  /** 最後に通知した版。 */
  readonly notified: string | null;
  /** 続いている失敗の回数。 */
  readonly failures: number;
  /** 次に引いてよい時刻 (ms)。 */
  readonly nextAt: number;
}

export function initialRevisionCheck(
  built: string | null,
  now: number
): RevisionCheckState {
  return {
    built: built && SHA_PATTERN.test(built) ? built : null,
    candidate: null,
    notified: null,
    failures: 0,
    nextAt: now + CHECK_INTERVAL_MS,
  };
}

/** 引いてよいか。表示中で時刻が来ていて、ビルドの版が分かっているときだけ。 */
export function isCheckDue(
  state: RevisionCheckState,
  now: number,
  visible: boolean
): boolean {
  return state.built !== null && visible && now >= state.nextAt;
}

/**
 * 観測を当てて次の状態を返す。`notify` は通知すべき版 (無ければ `null`)。
 */
export function observeRevision(
  state: RevisionCheckState,
  observation: RevisionObservation,
  now: number
): { state: RevisionCheckState; notify: string | null } {
  if (!observation.ok) {
    const failures = state.failures + 1;
    const delay = Math.min(CHECK_INTERVAL_MS * 2 ** failures, MAX_BACKOFF_MS);
    return { state: { ...state, failures, nextAt: now + delay }, notify: null };
  }
  const { sha } = observation;
  if (sha === state.built) {
    return {
      state: {
        ...state,
        candidate: null,
        failures: 0,
        nextAt: now + CHECK_INTERVAL_MS,
      },
      notify: null,
    };
  }
  if (sha !== state.candidate) {
    // 初めて見た別の版。揺れかもしれないので、早めにもう一度確かめる。
    return {
      state: {
        ...state,
        candidate: sha,
        failures: 0,
        nextAt: now + CONFIRM_DELAY_MS,
      },
      notify: null,
    };
  }
  const notify = sha === state.notified ? null : sha;
  return {
    state: {
      ...state,
      notified: notify ?? state.notified,
      failures: 0,
      nextAt: now + CHECK_INTERVAL_MS,
    },
    notify,
  };
}
