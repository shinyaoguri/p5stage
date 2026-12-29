/** 配信の状況 (#1280 / ADR 1280) の読み取りと、線の上の配置。 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchDeployments,
  parseDeployments,
  trackLayout,
  type Change,
} from "../src/lib/admin/deployments";
import { featureRows, type Phases } from "../src/lib/admin/features";

const change = (number: number) => ({
  kind: "feature",
  title: `変更 ${number}`,
  number,
  url: `https://github.com/shinyaoguri/p5stage/pull/${number}`,
});
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => change(i + 1));
const data = (production: number, beta: number) => ({
  updatedAt: "2026-12-26T07:05:00Z",
  deployedAt: {
    production: "2026-12-24T02:20:00Z",
    beta: "2026-12-26T06:29:00Z",
    dev: "2026-12-26T07:05:00Z",
  },
  waiting: { production: many(production), beta: many(beta), dev: [] },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseDeployments", () => {
  it("形が違う・リポジトリの外へつながるデータは断る", () => {
    expect(parseDeployments(data(1, 0)).waiting.production).toHaveLength(1);
    const outside = data(0, 0);
    outside.waiting.beta = [
      { ...change(1), url: "https://github.com/shinyaoguri/p5stage-evil/" },
    ];
    for (const broken of [
      null,
      {},
      outside,
      { ...data(0, 0), updatedAt: "昨日" },
      { ...data(0, 0), waiting: { production: [], beta: [] } },
    ]) {
      expect(() => parseDeployments(broken)).toThrow();
    }
  });
});

describe("機能の段階 (#1597)", () => {
  const phasesOf = (phases: unknown) =>
    parseDeployments({ ...data(0, 0), phases }).phases;

  it("記録に無い・知らない段階が混ざるときは、段階だけを読まない", () => {
    const table = { stageViewing: "beta" };
    const all = { production: table, beta: table, dev: table };
    expect(phasesOf(all)).toEqual(all);
    for (const broken of [
      undefined,
      { production: table, beta: table },
      { ...all, dev: {} },
      { ...all, dev: { stageViewing: "canary" } },
    ]) {
      expect(phasesOf(broken)).toBeNull();
    }
  });

  /** 使える ○・使えない ×。変わる予定があれば、それまでの回数を付ける。本番・Beta・Dev の順。 */
  const rows = (production: Phases, beta = production, dev = beta) =>
    Object.fromEntries(
      featureRows({ production, beta, dev }).map(({ name, cells }) => [
        name,
        [cells.production, cells.beta, cells.dev]
          .map((c) => `${c.usable ? "○" : "×"}${c.changesIn ?? ""}`)
          .join(" "),
      ])
    );

  it("同じ版でも、環境ごとの違いが出る", () => {
    expect(
      rows({
        castPerforming: "beta",
        revisionNotes: "dev",
        englishDefault: "production",
      })
    ).toEqual({ 英語の画面: "○ ○ ○", Cast: "× ○ ○", 版のメモ: "× × ○" });
  });

  it("まだ配っていない段階の変更は、今の列を変えず、何回先で変わるかを出す", () => {
    const now = { castPerforming: "beta" } as const;
    const next = { castPerforming: "production" } as const;
    expect(rows(now, now, next)).toEqual({ Cast: "×2 ○ ○" });
    expect(rows(now, next, next)).toEqual({ Cast: "×1 ○ ○" });
    // 段階を戻すとき。
    expect(rows(next, next, { castPerforming: "dev" })).toEqual({
      Cast: "○2 ○1 ○",
    });
  });

  it("先の版にだけある機能は、まだ使えない。段階を外した機能は、どこでも使える", () => {
    const base = { englishDefault: "production" } as const;
    expect(rows(base, base, { ...base, castPerforming: "beta" }).Cast).toBe(
      "× ×1 ○"
    );
    expect(rows({ ...base, castPerforming: "beta" }, base).Cast).toBe("×1 ○ ○");
  });

  it("同じ名前の機能は、違いが無ければ 1 行、あれば分ける", () => {
    expect(rows({ stageViewing: "beta", stageEditing: "beta" })).toEqual({
      ステージ: "× ○ ○",
    });
    expect(rows({ stageViewing: "production", stageEditing: "beta" })).toEqual({
      "ステージ (見る)": "○ ○ ○",
      "ステージ (作る)": "× ○ ○",
    });
  });

  it("この版の知らない機能は、識別子のまま最後に出す", () => {
    expect(Object.keys(rows({ later: "dev", castPerforming: "beta" }))).toEqual(
      ["Cast", "later"]
    );
  });
});

describe("fetchDeployments", () => {
  it("公開のブランチから読み、読めなければ null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetched = vi
      .fn()
      .mockResolvedValueOnce(Response.json(data(2, 1)))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetched);
    expect((await fetchDeployments(undefined))?.waiting.beta).toHaveLength(1);
    expect(fetched.mock.calls[0]?.[0]).toBe(
      "https://raw.githubusercontent.com/shinyaoguri/p5stage/deployed-versions/versions.json"
    );
    expect(await fetchDeployments(undefined)).toBeNull();
    expect(await fetchDeployments(undefined)).toBeNull();
  });
});

describe("trackLayout", () => {
  const layout = (production: number, beta: number) =>
    trackLayout(parseDeployments(data(production, beta)));
  const stops = (production: number, beta: number) =>
    layout(production, beta).stops.map(({ x, environments }) => [
      x,
      environments.join("="),
    ]);

  it("区間の長さが件数に比例し、点は駅の間に古い順に並ぶ", () => {
    expect(stops(3, 1)).toEqual([
      [0, "production"],
      [0.75, "beta"],
      [1, "dev"],
    ]);
    const { dots } = layout(3, 1);
    const xs = dots.map(({ x }) => x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(xs.filter((x) => x > 0 && x < 0.75)).toHaveLength(3);
    expect(dots.map(({ change }: { change: Change }) => change.number)).toEqual(
      [1, 2, 3, 1]
    );
  });

  it("件数が偏っても、環境の名前が重ならない幅を空ける", () => {
    expect(stops(60, 1)[1]).toEqual([0.85, "beta"]);
    expect(stops(1, 60)[1]).toEqual([0.15, "beta"]);
  });

  it("同じ版の環境は 1 つにまとめる", () => {
    expect(stops(0, 2)).toEqual([
      [0, "production=beta"],
      [1, "dev"],
    ]);
    expect(stops(2, 0)).toEqual([
      [0, "production"],
      [1, "beta=dev"],
    ]);
    expect(stops(0, 0)).toEqual([[0.5, "production=beta=dev"]]);
  });
});
