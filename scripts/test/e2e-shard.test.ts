import { describe, expect, it } from "vitest";

import { listTests, parseShard, pickShard } from "../e2e-shard.ts";

const spec = (file: string, title: string, projects = ["chromium"]) => ({
  title,
  file,
  tests: projects.map((projectName) => ({ projectName })),
});

const report = {
  config: { rootDir: "/repo/e2e" },
  suites: [
    {
      title: "a.spec.ts",
      file: "a.spec.ts",
      specs: [spec("a.spec.ts", "直に書いたテスト")],
      suites: [
        {
          title: "外側",
          file: "a.spec.ts",
          suites: [
            {
              title: "内側",
              file: "a.spec.ts",
              specs: [spec("a.spec.ts", "a > b でも割れない")],
            },
          ],
        },
      ],
    },
    {
      title: "b.spec.ts",
      file: "b.spec.ts",
      specs: [spec("b.spec.ts", "2 つの project", ["chromium", "p5-cdn"])],
    },
  ],
};

describe("E2E の台ごとの担当 (#1502)", () => {
  it("Playwright の一覧の書き方で、並びのまま取り出す", () => {
    expect(listTests(report).map(({ key }) => key)).toEqual([
      "[chromium] › a.spec.ts › 直に書いたテスト",
      "[chromium] › a.spec.ts › 外側 › 内側 › a > b でも割れない",
      "[chromium] › b.spec.ts › 2 つの project",
      "[p5-cdn] › b.spec.ts › 2 つの project",
    ]);
  });

  it("一覧の区切りが入った題は、黙って落とさずに止める", () => {
    const suites = [
      { title: "a", file: "a", specs: [spec("a", "設定 › 表示")] },
    ];
    expect(() => listTests({ ...report, suites })).toThrow("設定 › 表示");
  });

  it("どの件数でも、全件をちょうど 1 度ずつ、差 1 件以内で配る", () => {
    for (const count of [16, 17, 100, 1100]) {
      const all = Array.from({ length: count }, (_, i) => i);
      const shards = all.slice(0, 16).map((i) => pickShard(all, i + 1, 16));
      expect(shards.flat().sort((a, b) => a - b)).toEqual(all);
      const sizes = shards.map((shard) => shard.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });

  it("隣り合うテストを別々の台へ分ける", () => {
    const all = Array.from({ length: 64 }, (_, i) => i);
    expect(pickShard(all, 3, 16)).toEqual([2, 18, 34, 50]);
  });

  it.each([undefined, "", "0/16", "17/16", "1", "a/b"])(
    "台の指定 %s は受け付けない",
    (text) => {
      expect(() => parseShard(text)).toThrow("usage");
    }
  );
});
