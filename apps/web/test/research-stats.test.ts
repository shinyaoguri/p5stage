/**
 * 研究用の統計の送る側の判定 (#825 / ADR 0126 決定 3・5・8)。
 *
 * 送り先を出すのは一般公開の作品で、ポリシーの版があり、受け口が設定されているときだけ。
 * ブラウザでは、停止の印・GPC / DNT・保存不可のどれかに当たれば送らない。
 */

import { describe, expect, it } from "vitest";

import {
  STATS_OPT_OUT_STORAGE_KEY,
  STATS_OPT_OUT_VALUE,
  foregroundOf,
  readStatsStorage,
  researchStatsAllowed,
  researchStatsEndpoint,
  researchStatsOrigin,
  researchStatsStarted,
  researchStatsState,
  writeStatsOptOut,
  type StatsSignals,
  type StatsStorage,
} from "../src/lib/stats/research";

const WEB = "https://p5stage.org";
const STATS = "https://stats.p5stage.org";

describe("researchStatsOrigin", () => {
  it("受け口のオリジンに正規化する", () => {
    expect(researchStatsOrigin("https://stats.p5stage.org/", WEB)).toBe(STATS);
    expect(researchStatsOrigin(" http://localhost:8794 ", WEB)).toBe(
      "http://localhost:8794"
    );
  });

  it("空・読めない値・http(s) 以外・本体と同じオリジンは送らない", () => {
    expect(researchStatsOrigin(undefined, WEB)).toBeNull();
    expect(researchStatsOrigin("", WEB)).toBeNull();
    expect(researchStatsOrigin("   ", WEB)).toBeNull();
    expect(researchStatsOrigin("stats.p5stage.org", WEB)).toBeNull();
    expect(researchStatsOrigin("ftp://stats.p5stage.org", WEB)).toBeNull();
    expect(researchStatsOrigin("https://p5stage.org/stats", WEB)).toBeNull();
  });
});

describe("researchStatsStarted", () => {
  it("ポリシーの版と受け口の両方がそろうまで、送り始めていない", () => {
    const privacyVersion = "2027-01-15";
    expect(researchStatsStarted({ privacyVersion, statsOrigin: STATS })).toBe(
      true
    );
    expect(researchStatsStarted({ privacyVersion, statsOrigin: null })).toBe(
      false
    );
    expect(
      researchStatsStarted({ privacyVersion: null, statsOrigin: STATS })
    ).toBe(false);
  });
});

describe("researchStatsEndpoint", () => {
  const base = {
    visibility: "public" as const,
    privacyVersion: "2027-01-15",
    statsOrigin: STATS,
  };

  it("一般公開・ポリシーの版あり・受け口ありなら受け口の URL を出す", () => {
    expect(researchStatsEndpoint(base)).toBe(
      "https://stats.p5stage.org/v1/events"
    );
  });

  it("限定公開の作品には出さない", () => {
    expect(
      researchStatsEndpoint({ ...base, visibility: "unlisted" })
    ).toBeNull();
  });

  it("プライバシーポリシーの版が null の間は出さない", () => {
    expect(researchStatsEndpoint({ ...base, privacyVersion: null })).toBeNull();
  });

  it("受け口が設定されていなければ出さない", () => {
    expect(researchStatsEndpoint({ ...base, statsOrigin: null })).toBeNull();
  });
});

/** Map で持つ localStorage の代わり。 */
function memoryStorage(initial: Record<string, string> = {}): StatsStorage & {
  readonly values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

describe("readStatsStorage", () => {
  it("書けて読めれば保存できる。停止の印が無ければ停止していない", () => {
    const storage = memoryStorage();
    expect(readStatsStorage(() => storage)).toEqual({
      kind: "available",
      optedOut: false,
    });
    // 確かめるために書いた値は残さない (端末に識別子も痕跡も置かない)。
    expect([...storage.values.keys()]).toEqual([]);
  });

  it("停止の印があれば停止", () => {
    const storage = memoryStorage({
      [STATS_OPT_OUT_STORAGE_KEY]: STATS_OPT_OUT_VALUE,
    });
    expect(readStatsStorage(() => storage)).toEqual({
      kind: "available",
      optedOut: true,
    });
  });

  it("storage が無い・取り出しで投げる・書くと投げる・書いた値が読めないなら保存できない", () => {
    expect(readStatsStorage(() => null)).toEqual({ kind: "unavailable" });
    expect(
      readStatsStorage(() => {
        throw new Error("SecurityError");
      })
    ).toEqual({ kind: "unavailable" });
    expect(
      readStatsStorage(() => ({
        ...memoryStorage(),
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      }))
    ).toEqual({ kind: "unavailable" });
    expect(
      readStatsStorage(() => ({
        ...memoryStorage(),
        setItem: () => undefined,
      }))
    ).toEqual({ kind: "unavailable" });
  });
});

describe("researchStatsAllowed", () => {
  const allowed: StatsSignals = {
    globalPrivacyControl: undefined,
    doNotTrack: [null, undefined],
    storage: { kind: "available", optedOut: false },
  };

  it("信号が無く、保存できて停止していなければ送る", () => {
    expect(researchStatsAllowed(allowed)).toBe(true);
    expect(
      researchStatsAllowed({
        ...allowed,
        globalPrivacyControl: false,
        doNotTrack: ["0", "unspecified"],
      })
    ).toBe(true);
  });

  it("停止の印があれば送らない", () => {
    expect(
      researchStatsAllowed({
        ...allowed,
        storage: { kind: "available", optedOut: true },
      })
    ).toBe(false);
  });

  it("Global Privacy Control は停止とみなす", () => {
    expect(
      researchStatsAllowed({ ...allowed, globalPrivacyControl: true })
    ).toBe(false);
  });

  it("DNT は停止とみなす (どの置き場の値でも)", () => {
    for (const value of ["1", "yes", 1]) {
      expect(
        researchStatsAllowed({ ...allowed, doNotTrack: [null, value] })
      ).toBe(false);
    }
  });

  it("保存できない環境では送らない", () => {
    expect(
      researchStatsAllowed({ ...allowed, storage: { kind: "unavailable" } })
    ).toBe(false);
  });
});

describe("researchStatsState", () => {
  const sending: StatsSignals = {
    globalPrivacyControl: undefined,
    doNotTrack: [null, undefined],
    storage: { kind: "available", optedOut: false },
  };

  it("4 つの状態に分ける (送っている・止めた・GPC / DNT・保存できない)", () => {
    expect(researchStatsState(sending)).toBe("sending");
    expect(
      researchStatsState({
        ...sending,
        storage: { kind: "available", optedOut: true },
      })
    ).toBe("opted-out");
    expect(researchStatsState({ ...sending, globalPrivacyControl: true })).toBe(
      "signal"
    );
    expect(researchStatsState({ ...sending, doNotTrack: ["1"] })).toBe(
      "signal"
    );
    expect(
      researchStatsState({ ...sending, storage: { kind: "unavailable" } })
    ).toBe("storage");
  });

  it("ブラウザの信号は、停止の印や保存の可否より先に理由として出す", () => {
    // 信号があれば止める操作は出さない (印を消しても送らないので、再開を見せない)。
    expect(
      researchStatsState({
        globalPrivacyControl: true,
        doNotTrack: [],
        storage: { kind: "available", optedOut: true },
      })
    ).toBe("signal");
    expect(
      researchStatsState({
        globalPrivacyControl: undefined,
        doNotTrack: ["yes"],
        storage: { kind: "unavailable" },
      })
    ).toBe("signal");
  });

  it("送ってよいのは「送っている」のときだけ", () => {
    for (const signals of [
      sending,
      { ...sending, globalPrivacyControl: true },
      { ...sending, storage: { kind: "unavailable" } as const },
      { ...sending, storage: { kind: "available", optedOut: true } as const },
    ]) {
      expect(researchStatsAllowed(signals)).toBe(
        researchStatsState(signals) === "sending"
      );
    }
  });
});

describe("writeStatsOptOut", () => {
  it("止めると印を書き、再開すると印を消す", () => {
    const storage = memoryStorage();
    expect(writeStatsOptOut(() => storage, true)).toBe(true);
    expect(storage.values.get(STATS_OPT_OUT_STORAGE_KEY)).toBe(
      STATS_OPT_OUT_VALUE
    );
    expect(readStatsStorage(() => storage)).toEqual({
      kind: "available",
      optedOut: true,
    });

    expect(writeStatsOptOut(() => storage, false)).toBe(true);
    expect(storage.values.has(STATS_OPT_OUT_STORAGE_KEY)).toBe(false);
    expect(readStatsStorage(() => storage)).toEqual({
      kind: "available",
      optedOut: false,
    });
  });

  it("書けない・書いた値が読み戻せないなら失敗を返す", () => {
    expect(writeStatsOptOut(() => null, true)).toBe(false);
    expect(
      writeStatsOptOut(() => {
        throw new Error("denied");
      }, true)
    ).toBe(false);
    expect(
      writeStatsOptOut(
        () => ({
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
        }),
        true
      )
    ).toBe(false);
    // 再開で印が消えないなら失敗 (止めたままなのに再開したように見せない)。
    expect(
      writeStatsOptOut(
        () => ({
          getItem: () => STATS_OPT_OUT_VALUE,
          setItem: () => undefined,
          removeItem: () => undefined,
        }),
        false
      )
    ).toBe(false);
  });
});

describe("foregroundOf", () => {
  it("visible / hidden だけを前面かどうかに読み、他は分からない", () => {
    expect(foregroundOf("visible")).toBe(true);
    expect(foregroundOf("hidden")).toBe(false);
    expect(foregroundOf("prerender")).toBeNull();
    expect(foregroundOf(undefined)).toBeNull();
  });
});
