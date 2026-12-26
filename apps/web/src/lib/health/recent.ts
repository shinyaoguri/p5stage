/**
 * 直前の結果を短い時間だけ使い回す (#1283 / ADR 1283)。
 *
 * `/api/health` は誰でも叩けて、1 回ごとに D1・R2・Durable Object へ届く。同じ実体 (isolate) に
 * 続けて来た要求には直前の結果を返す。外形監視は分単位で見るので、数秒の遅れは差し支えない。
 *
 * 使い回すのは終わった結果だけ。進行中の Promise を別の要求と分け合うと、Workers では先の要求の
 * 入出力を待てずに固まる。
 */

/** 使い回す時間 (ミリ秒)。 */
export const HEALTH_REUSE_MS = 15_000;

export function reuseRecent<T>(
  run: () => Promise<T>,
  maxAgeMs: number = HEALTH_REUSE_MS,
  clock: () => number = Date.now
): () => Promise<T> {
  let last: { readonly at: number; readonly value: T } | null = null;
  return async () => {
    if (last !== null && clock() - last.at < maxAgeMs) return last.value;
    const value = await run();
    last = { at: clock(), value };
    return value;
  };
}
