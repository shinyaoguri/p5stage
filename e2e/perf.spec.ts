/**
 * エディタページの体感の計測 (`@perf`、#18)。**何も検証しない**、数字を出すだけ。
 *
 * 初期 JS を削る前に、毎回同じ手順で比べられる数字を置く。数字が無いと
 * 「消しても速くなったか」「消しても平気か」を判断できない。
 *
 * 取るもの (`/edit` を開くたびに 1 組、回線の条件ごとに `RUNS` 回の中央値):
 *
 * - **打てるまで**: ページの読み込み開始から、エディタにフォーカスが入るまで。
 *   エディタは初期化の最後に `editor.focus()` を呼ぶので (edit.astro)、フォーカスが
 *   入った時点で打てる。ページの中で `requestAnimationFrame` ごとに見て時刻を残す
 * - **補完が効き始めるまで**: 打てるようになったらすぐ `sketch.js` に 1 文字 100ms で `createCan` と打ち、
 *   `createCanvas` の候補が選ばれた状態で出るまで。補完は JavaScript の言語サービス
 *   (`ts.worker`) と p5 の型定義を待つので、打てるまでの道には乗らない読み込みがここに出る。
 *   読み込み開始からの時刻と、打ち始めてからの時間の両方を残す。**取れない回がある** (60 秒待っても
 *   出ない。#985) ので、回線ごとに取れた回の数 (観測 k/N) と各回の値を並べ、中央値は取れた回だけで
 *   出す。中央値だけで前後を比べない (取れた回が減ったのか速くなったのかを区別できない)。
 *   間を空けずに打つと、TypeScript の補完の登録前に打ち終わり、候補を取り逃がすことがあった。
 *   人の打鍵に近づけて登録前に打ち終わりにくくする (#1038 案 A)。登録待ちも打ち直しもしない。
 *   候補が選ばれるまでには入力時間も含まれる。以前の間隔指定なしの結果とは分けて読む。
 * - **LCP**: Largest Contentful Paint (PerformanceObserver で取得する)
 * - **それまでに読んだ JS**: 打てるまでに読み終えたスクリプトの大きさ (展開後) と数
 *
 * 回線の条件は 2 つ (`NETWORKS`)。localhost で測ると転送の時間がほぼ入らない (打てるまでが
 * ほぼ CPU の時間になる) ので、CDP の `Network.emulateNetworkConditions` で絞った数字を
 * 並べる。絞りの値は結果の JSON に一緒に残す (後で値を変えたときに比べ間違えないように)。
 *
 * 普段の E2E からは `grepInvert` で外してある (playwright.config.ts)。手元で
 * `npm run perf` で走らせると、表を出して `e2e/perf/result.json` に残す (gitignore 済み)。
 * 値は機械と負荷で揺れる。**同じ機械で前後を比べる**ためのもので、絶対値に意味は無い。
 */

import { mkdirSync, writeFileSync } from "node:fs";

import { test, type Browser } from "@playwright/test";

import { editorModifier } from "./helpers";
import { COMPLETION_INPUT, typeCompletionPrefix } from "./perf-input";
import {
  formatMs,
  formatObserved,
  formatRuns,
  median,
  summarizeObserved,
} from "./perf-summary";

const RUNS = 5;
const OUT = "e2e/perf";

/** CDP の `Network.emulateNetworkConditions` に渡す値 (速さはバイト / 秒)。 */
interface NetworkConditions {
  readonly latency: number;
  readonly downloadThroughput: number;
  readonly uploadThroughput: number;
}

interface Network {
  readonly name: string;
  /** null は絞らない (localhost のまま)。 */
  readonly conditions: NetworkConditions | null;
}

const MBPS = (1000 * 1000) / 8;

/**
 * 測る回線。4G 相当の値は目安 (下り 9Mbps・上り 1.5Mbps・往復の遅れ 60ms)。
 * 狙いは「転送の時間が入った数字」を見ることで、特定の回線を再現することではない。
 */
const NETWORKS: readonly Network[] = [
  { name: "絞り無し", conditions: null },
  {
    name: "4G 相当",
    conditions: {
      latency: 60,
      downloadThroughput: 9 * MBPS,
      uploadThroughput: 1.5 * MBPS,
    },
  },
];

interface Sample {
  readonly typableMs: number;
  readonly completionMs: number | null;
  readonly completionAfterTypingMs: number | null;
  readonly lcpMs: number | null;
  readonly scriptCount: number;
  readonly scriptBytes: number;
}

interface PerfMarks {
  __perfTypable?: number;
  __perfTypingStarted?: number;
  __perfCompletion?: number;
  __perfLcp?: number;
}

/** まっさらなコンテキストで `/edit` を 1 回開いて測る。 */
async function measure(browser: Browser, network: Network): Promise<Sample> {
  // 毎回まっさらなコンテキストで開く (キャッシュ・IndexedDB の下書きを持ち越さない)。
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    if (network.conditions !== null) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        ...network.conditions,
      });
    }

    await page.addInitScript(
      ({ expected }) => {
        const marks = window as unknown as PerfMarks;
        new PerformanceObserver((list) => {
          const last = list.getEntries().at(-1);
          if (last !== undefined) marks.__perfLcp = last.startTime;
        }).observe({ type: "largest-contentful-paint", buffered: true });

        // 打ち始め。エディタへの最初の打鍵の時刻 (Playwright の往復の分を含めないため、
        // ページの中で取る)。
        window.addEventListener(
          "keydown",
          () => {
            marks.__perfTypingStarted ??= performance.now();
          },
          { capture: true }
        );

        const watchTypable = (): void => {
          const active = document.activeElement;
          if (active !== null && active.closest("#editor") !== null) {
            marks.__perfTypable = performance.now();
            return;
          }
          requestAnimationFrame(watchTypable);
        };
        requestAnimationFrame(watchTypable);

        const watchCompletion = (): void => {
          const focused = document.querySelector(
            ".suggest-widget.visible .monaco-list-row.focused"
          );
          if (focused?.textContent?.includes(expected)) {
            marks.__perfCompletion = performance.now();
            return;
          }
          requestAnimationFrame(watchCompletion);
        };
        requestAnimationFrame(watchCompletion);
      },
      { expected: COMPLETION_INPUT.expected }
    );

    await page.goto("/edit");
    await page.waitForFunction(
      () => (window as unknown as PerfMarks).__perfTypable !== undefined,
      undefined,
      { timeout: 60_000 }
    );

    // 打てるようになったらすぐ打つ。フォーカスはエディタにあるので、クリックは要らない
    // (クリックの位置で中身の途中に入らないよう、全部選んで消してから打つ)。
    const modifier = await editorModifier(page);
    await page.keyboard.press(`${modifier}+a`);
    await page.keyboard.press("Delete");
    await typeCompletionPrefix(page.keyboard);
    const completed = await page
      .waitForFunction(
        () => (window as unknown as PerfMarks).__perfCompletion !== undefined,
        undefined,
        { timeout: 60_000 }
      )
      .then(() => true)
      .catch(() => false);

    return await page.evaluate((completed) => {
      const marks = window as unknown as Required<PerfMarks>;
      const scripts = performance
        .getEntriesByType("resource")
        .filter(
          (entry): entry is PerformanceResourceTiming =>
            entry instanceof PerformanceResourceTiming &&
            (entry.initiatorType === "script" || entry.name.endsWith(".js")) &&
            entry.responseEnd <= marks.__perfTypable
        );
      return {
        typableMs: Math.round(marks.__perfTypable),
        completionMs: completed ? Math.round(marks.__perfCompletion) : null,
        completionAfterTypingMs:
          completed && marks.__perfTypingStarted !== undefined
            ? Math.round(marks.__perfCompletion - marks.__perfTypingStarted)
            : null,
        lcpMs:
          marks.__perfLcp === undefined ? null : Math.round(marks.__perfLcp),
        scriptCount: scripts.length,
        scriptBytes: scripts.reduce(
          (sum, entry) => sum + entry.decodedBodySize,
          0
        ),
      };
    }, completed);
  } finally {
    await context.close();
  }
}

test.describe("エディタの体感 @perf", () => {
  test("/edit を開いてから打てるまでと、補完が効き始めるまで @perf", async ({
    browser,
  }) => {
    test.setTimeout(NETWORKS.length * RUNS * 120_000);

    const results = [];
    for (const network of NETWORKS) {
      const samples: Sample[] = [];
      for (let run = 0; run < RUNS; run += 1) {
        samples.push(await measure(browser, network));
      }
      const completion = summarizeObserved(
        samples.map((sample) => sample.completionMs)
      );
      results.push({
        network: network.name,
        conditions: network.conditions,
        runs: RUNS,
        typableMs: median(samples.map((sample) => sample.typableMs)),
        // 補完が選ばれた状態で出るのを観測できた回の数 (k/N の k。N は runs)。
        // completionMs・completionAfterTypingMs は、観測できた回だけの中央値。
        completionObserved: completion.observed,
        completionMs: completion.median,
        completionAfterTypingMs: summarizeObserved(
          samples.map((sample) => sample.completionAfterTypingMs)
        ).median,
        lcpMs: summarizeObserved(samples.map((sample) => sample.lcpMs)).median,
        scriptCount: median(samples.map((sample) => sample.scriptCount)),
        scriptKb: Math.round(
          median(samples.map((sample) => sample.scriptBytes)) / 1024
        ),
        samples,
      });
    }

    mkdirSync(OUT, { recursive: true });
    writeFileSync(
      `${OUT}/result.json`,
      `${JSON.stringify({ completionInput: COMPLETION_INPUT, results }, null, 2)}\n`
    );
    console.log(
      `補完の入力条件 ${COMPLETION_INPUT.prefix} → ${COMPLETION_INPUT.expected}（1 文字 ${COMPLETION_INPUT.delayMs}ms、入力時間を含む）`
    );
    console.log(
      results
        .map((result) =>
          [
            `/edit — ${result.network} (${result.runs} 回の中央値)`,
            `  打てるまで: ${formatMs(result.typableMs)}`,
            `  補完が効き始めるまで: ${formatMs(result.completionMs)} (打ち始めてから ${formatMs(result.completionAfterTypingMs)})`,
            `    ${formatObserved({ observed: result.completionObserved, runs: result.runs })} (中央値は観測できた回だけ)。各回: ${formatRuns(result.samples.map((sample) => sample.completionMs))}`,
            `  LCP: ${formatMs(result.lcpMs)}`,
            `  打てるまでに読んだ JS: ${result.scriptCount} 個 / ${result.scriptKb}KB (展開後)`,
          ].join("\n")
        )
        .join("\n\n")
    );
  });
});
