/**
 * ヘルスチェックの判定 (#319)。1 つでも落ちた依存があれば degraded になり、
 * 投げる・固まるプローブも落ちたと数えることを確かめる。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type HealthProbes,
  PROBE_TIMEOUT_MS,
  runHealthChecks,
} from "../src/lib/health/checks";

const ok = (): Promise<unknown> => Promise.resolve(null);

function probes(overrides: Partial<HealthProbes> = {}): HealthProbes {
  return { d1: ok, content: ok, blobs: ok, live: ok, ...overrides };
}

describe("runHealthChecks", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("全部通れば ok", async () => {
    await expect(runHealthChecks(probes())).resolves.toEqual({
      status: "ok",
      checks: { d1: true, content: true, blobs: true, live: true },
    });
  });

  it("1 つでも拒否されれば degraded で、その依存だけ false", async () => {
    const report = await runHealthChecks(
      probes({ blobs: () => Promise.reject(new Error("R2 down")) })
    );
    expect(report).toEqual({
      status: "degraded",
      checks: { d1: true, content: true, blobs: false, live: true },
    });
  });

  it("同期に投げるプローブも落ちたと数え、エラーの中身を出さない", async () => {
    const report = await runHealthChecks(
      probes({
        d1: () => {
          throw new Error("secret detail");
        },
      })
    );
    expect(report.status).toBe("degraded");
    expect(report.checks.d1).toBe(false);
    expect(JSON.stringify(report)).not.toContain("secret detail");
  });

  it("上限までに返らないプローブは落ちたと数え、応答全体は待たされない", async () => {
    vi.useFakeTimers();
    const pending = runHealthChecks(
      probes({ live: () => new Promise<never>(() => {}) })
    );
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({
      status: "degraded",
      checks: { d1: true, content: true, blobs: true, live: false },
    });
  });

  it("上限ちょうど手前に返ったプローブは通ったと数える", async () => {
    vi.useFakeTimers();
    const pending = runHealthChecks(
      probes({
        live: () =>
          new Promise((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS - 1)),
      })
    );
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ status: "ok" });
  });
});
