/**
 * 研究用の統計の制作過程の計測 (#826 / ADR 0126 決定 5)。何をいつ送るかだけを決める純ロジック。
 *
 * 作品ページの 1 表示 (ページを開いてから離れるまで) について、コードを開く・過去の版を選ぶ・
 * エディタを開くのそれぞれで、
 *
 * - `available`: その操作ができた表示。操作ができるようになった時点で、前面なら 1 回送る。
 *   前面でなければ、前面になってから送る
 * - `used`: その表示での最初の明示操作。前面での操作だけを数え、1 回だけ送る
 *
 * を最大 1 回ずつ数える。`used` は必ず `available` の後に送る (操作できたから操作した)。
 * 何を明示操作とみなすか (`?view=` の指定・自動更新・プログラムによる切り替えを除く) は
 * 呼び出し側が決め、ここへは明示操作だけを知らせる。停止・公開範囲の判定もここではしない。
 */

import {
  STATS_SPEC_VERSION,
  type StatsEvent,
  type StatsMetric,
  type StatsStage,
} from "@p5stage/shared";

/** 制作過程の計測。 */
export type ProcessMetric = Exclude<StatsMetric, "view" | "page">;

/** 送る順に並べる (前面になったときにまとめて送る `available` の順)。 */
const PROCESS_METRICS: readonly ProcessMetric[] = [
  "code",
  "revision",
  "editor",
];

function event(m: ProcessMetric, e: StatsStage): StatsEvent {
  return { v: STATS_SPEC_VERSION, m, e };
}

export class ProcessStatsLedger {
  #foreground: boolean;
  /** この表示でできるようになった操作。 */
  readonly #possible = new Set<ProcessMetric>();
  /** この表示で送った (送ると決めた) `計測.段階`。 */
  readonly #sent = new Set<`${ProcessMetric}.${StatsStage}`>();

  constructor(foreground: boolean) {
    this.#foreground = foreground;
  }

  /** その操作ができるようになった。いま送るものを返す。 */
  available(metric: ProcessMetric): StatsEvent[] {
    this.#possible.add(metric);
    if (!this.#foreground) return [];
    return this.#take(metric, "available");
  }

  /** その操作を明示的に行った。いま送るものを返す。前面でなければ数えない。 */
  used(metric: ProcessMetric): StatsEvent[] {
    if (!this.#foreground) return [];
    this.#possible.add(metric);
    return [...this.#take(metric, "available"), ...this.#take(metric, "used")];
  }

  /** 前面かどうかが変わった。前面になったら、待たせていた `available` を返す。 */
  setForeground(foreground: boolean): StatsEvent[] {
    this.#foreground = foreground;
    if (!foreground) return [];
    return PROCESS_METRICS.filter((metric) =>
      this.#possible.has(metric)
    ).flatMap((metric) => this.#take(metric, "available"));
  }

  #take(metric: ProcessMetric, stage: StatsStage): StatsEvent[] {
    const key = `${metric}.${stage}` as const;
    if (this.#sent.has(key)) return [];
    this.#sent.add(key);
    return [event(metric, stage)];
  }
}
