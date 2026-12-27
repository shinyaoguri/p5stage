/**
 * 未ログインの人の、1 つのページ表示の要約 (#1342 / ADR 0815 決定 2)。
 *
 * 操作の列はブラウザの中だけに置き、離れるときに区間と有無へ丸める。1 つの表示から作る要約は 1 つ。
 */

import {
  STATS_SECONDS,
  type ResearchLogKind,
  type StatsPage,
} from "@p5stage/shared";

import type { Target } from "./log-recorder";
import type { WorkFeatures } from "./work-features";

type Action = "code" | "revision";
type Clock = Target | "any";

function seconds(ms: number | undefined): StatsPage["any"] {
  if (ms === undefined) return "none";
  const from = STATS_SECONDS.findLast((bound) => ms >= bound * 1000) ?? 0;
  return `${from}`;
}

export class PageSummary {
  readonly #now: () => number;
  readonly #shown = new Map<Clock, number>();
  readonly #used = new Set<Action>();
  readonly #moves = new Set<"code-revision" | "revision-code">();
  #visible: ReadonlySet<Target> = new Set();
  #since: number;
  #last: Action | null = null;

  constructor(now: () => number) {
    this.#now = now;
    this.#since = now();
  }

  /** 今見えている対象の全部を知らせる。 */
  setVisible(visible: ReadonlySet<Target>): void {
    this.#count();
    this.#visible = new Set(visible);
    this.#count();
  }

  /** 明示操作。コードを出した・過去の版を選んだだけを数える。 */
  operate(
    kind: ResearchLogKind,
    values: Readonly<Record<string, string>>
  ): void {
    if (kind !== "code" && kind !== "revision") return;
    if (values.to === "closed" || values.back === "latest") return;
    this.#used.add(kind);
    if (this.#last === "code" && kind === "revision") {
      this.#moves.add("code-revision");
    }
    if (this.#last === "revision" && kind === "code") {
      this.#moves.add("revision-code");
    }
    this.#last = kind;
  }

  /**
   * 要約を作る。何も見えなかった表示は `null`。
   *
   * @param available この表示でできた操作
   */
  build(
    base: WorkFeatures & Pick<StatsPage, "entry" | "live">,
    available: ReadonlySet<Action>
  ): StatsPage | null {
    this.#count();
    if (!this.#shown.has("any")) return null;
    const state = (action: Action): StatsPage["code"] => {
      if (this.#used.has(action)) return "used";
      return available.has(action) ? "unused" : "unavailable";
    };
    const [move] = this.#moves;
    return {
      ...base,
      code: state("code"),
      revision: state("revision"),
      moves: this.#moves.size > 1 ? "both" : (move ?? "none"),
      work: seconds(this.#shown.get("work")),
      sourceCode: seconds(this.#shown.get("code")),
      past: seconds(this.#shown.get("past")),
      any: seconds(this.#shown.get("any")),
    };
  }

  /** 前回から今までを、見えていた対象に足す。重なった時間は `any` には 1 度だけ足す。 */
  #count(): void {
    const now = this.#now();
    const elapsed = Math.max(now - this.#since, 0);
    this.#since = now;
    if (this.#visible.size === 0) return;
    for (const clock of [...this.#visible, "any"] as const) {
      this.#shown.set(clock, (this.#shown.get(clock) ?? 0) + elapsed);
    }
  }
}
