/**
 * ヘルスチェックの依存確認 (#319 / ADR 0050)。外形監視 (Upptime) が `/api/health` を
 * 定期的に叩き、トップページだけでは検出できない依存の故障 (D1・R2・Durable Object) を
 * 503 で知らせる。
 *
 * プローブは関数で受け、ここでは並べ方と判定だけを持つ (単体テストで差し替えるため)。
 */

/** 確かめる依存。キーは応答の `checks` にそのまま出る。 */
export type HealthProbes = {
  /** D1 (`DB`) にクエリが通るか */
  d1: () => Promise<unknown>;
  /** R2 (`CONTENT`・リビジョンのコピー) を読めるか */
  content: () => Promise<unknown>;
  /** R2 (`BLOBS`・アセットの正本) を読めるか */
  blobs: () => Promise<unknown>;
  /** Durable Object (`SKETCH_CHANNEL`・ライブ) に届くか */
  live: () => Promise<unknown>;
};

export type HealthReport = {
  status: "ok" | "degraded";
  checks: Record<keyof HealthProbes, boolean>;
};

/**
 * 1 つのプローブに待つ上限。監視側 (Upptime) の既定のタイムアウトより十分短くし、
 * 1 つが固まっても応答全体は 503 で返るようにする。
 */
export const PROBE_TIMEOUT_MS = 3_000;

/**
 * 全プローブを並列に走らせる。投げた・上限までに返らなかったプローブは `false`。
 * **エラーの中身は返さない** (誰でも叩ける入口なので内部の情報を出さない)。
 */
export async function runHealthChecks(
  probes: HealthProbes,
  timeoutMs: number = PROBE_TIMEOUT_MS
): Promise<HealthReport> {
  const names = Object.keys(probes) as (keyof HealthProbes)[];
  const results = await Promise.all(
    names.map((name) => passes(probes[name], timeoutMs))
  );
  const checks = Object.fromEntries(
    names.map((name, index) => [name, results[index]])
  ) as HealthReport["checks"];
  return {
    status: results.every(Boolean) ? "ok" : "degraded",
    checks,
  };
}

async function passes(
  probe: () => Promise<unknown>,
  timeoutMs: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(probe)
        .then(() => true),
      timeout,
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
