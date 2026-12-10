/**
 * 呼び出しを `intervalMs` に 1 回まで絞り、間隔の内に来た最後の呼び出しは間隔が明けた時点で
 * 1 回だけ実行する (後端あり)。
 *
 * 後端を持つのは、作品の上の手の知らせ (`activity` — #505) で**最後の動きを落とさない**ため。
 * 札から作品の上へ移って手を止めたとき、その動きが間隔の内だと知らせが届かず、本体は
 * ポインタが作品の上にあることを知らないまま札を出し続けていた (#527 — preview を本体と
 * 別のプロセスに分けると、作品の上の動きは本体の文書にまったく届かなくなる)。
 */
export interface TrailingThrottleClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: TrailingThrottleClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as number),
};

export function trailingThrottle(
  run: () => void,
  intervalMs: number,
  clock: TrailingThrottleClock = realClock
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  let pending: unknown = null;

  const fire = (): void => {
    pending = null;
    last = clock.now();
    run();
  };

  return () => {
    const wait = intervalMs - (clock.now() - last);
    if (wait <= 0) {
      // 後端の予約が残っていれば、いま送るのでそれは要らない。
      if (pending !== null) clock.clearTimeout(pending);
      fire();
      return;
    }
    pending ??= clock.setTimeout(fire, wait);
  };
}
