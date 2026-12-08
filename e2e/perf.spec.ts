/**
 * エディタページの体感の計測 (`@perf`、#18)。**何も検証しない**、数字を出すだけ。
 *
 * 初期 JS を削る前に、毎回同じ手順で比べられる数字を置く。数字が無いと
 * 「消しても速くなったか」「消しても平気か」を判断できない。
 *
 * 取るもの (`/edit` を開くたびに 1 組、`RUNS` 回の中央値):
 *
 * - **打てるまで**: ページの読み込み開始から、エディタにフォーカスが入るまで。
 *   エディタは初期化の最後に `editor.focus()` を呼ぶので (edit.astro)、フォーカスが
 *   入った時点で打てる。ページの中で `requestAnimationFrame` ごとに見て時刻を残す
 * - **LCP**: Largest Contentful Paint (PerformanceObserver で取得する)
 * - **それまでに読んだ JS**: 打てるまでに読み終えたスクリプトの大きさ (展開後) と数
 *
 * 普段の E2E からは `grepInvert` で外してある (playwright.config.ts)。手元で
 * `npm run perf` で走らせると、表を出して `e2e/perf/result.json` に残す (gitignore 済み)。
 * 値は機械と負荷で揺れる。**同じ機械で前後を比べる**ためのもので、絶対値に意味は無い。
 */

import { mkdirSync, writeFileSync } from "node:fs";

import { test } from "@playwright/test";

const RUNS = 5;
const OUT = "e2e/perf";

interface Sample {
  readonly typableMs: number;
  readonly lcpMs: number | null;
  readonly scriptCount: number;
  readonly scriptBytes: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

test.describe("エディタの体感 @perf", () => {
  test("/edit を開いてから打てるまで @perf", async ({ browser }) => {
    test.setTimeout(RUNS * 60_000);
    const samples: Sample[] = [];

    for (let run = 0; run < RUNS; run += 1) {
      // 毎回まっさらなコンテキストで開く (キャッシュ・IndexedDB の下書きを持ち越さない)。
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(() => {
        const marks = window as unknown as {
          __perfTypable?: number;
          __perfLcp?: number;
        };
        new PerformanceObserver((list) => {
          const last = list.getEntries().at(-1);
          if (last !== undefined) marks.__perfLcp = last.startTime;
        }).observe({ type: "largest-contentful-paint", buffered: true });

        const watch = (): void => {
          const active = document.activeElement;
          if (active !== null && active.closest("#editor") !== null) {
            marks.__perfTypable = performance.now();
            return;
          }
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      });

      await page.goto("/edit");
      await page.waitForFunction(
        () =>
          (window as unknown as { __perfTypable?: number }).__perfTypable !==
          undefined,
        undefined,
        { timeout: 60_000 }
      );

      samples.push(
        await page.evaluate(() => {
          const marks = window as unknown as {
            __perfTypable: number;
            __perfLcp?: number;
          };
          const scripts = performance
            .getEntriesByType("resource")
            .filter(
              (entry): entry is PerformanceResourceTiming =>
                entry instanceof PerformanceResourceTiming &&
                (entry.initiatorType === "script" ||
                  entry.name.endsWith(".js")) &&
                entry.responseEnd <= marks.__perfTypable
            );
          return {
            typableMs: Math.round(marks.__perfTypable),
            lcpMs:
              marks.__perfLcp === undefined
                ? null
                : Math.round(marks.__perfLcp),
            scriptCount: scripts.length,
            scriptBytes: scripts.reduce(
              (sum, entry) => sum + entry.decodedBodySize,
              0
            ),
          };
        })
      );
      await context.close();
    }

    const lcps = samples
      .map((sample) => sample.lcpMs)
      .filter((value): value is number => value !== null);
    const result = {
      runs: RUNS,
      typableMs: median(samples.map((sample) => sample.typableMs)),
      lcpMs: lcps.length === 0 ? null : median(lcps),
      scriptCount: median(samples.map((sample) => sample.scriptCount)),
      scriptKb: Math.round(
        median(samples.map((sample) => sample.scriptBytes)) / 1024
      ),
      samples,
    };

    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/result.json`, `${JSON.stringify(result, null, 2)}\n`);
    console.log(
      [
        `/edit (${RUNS} 回の中央値)`,
        `  打てるまで: ${result.typableMs}ms`,
        `  LCP: ${result.lcpMs ?? "取れず"}ms`,
        `  それまでに読んだ JS: ${result.scriptCount} 個 / ${result.scriptKb}KB (展開後)`,
      ].join("\n")
    );
  });
});
