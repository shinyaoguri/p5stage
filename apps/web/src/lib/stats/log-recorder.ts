/**
 * 1 つのページ表示の、操作の記録 (#1342 / ADR 0815 決定 3〜5)。いつ何を残すかを決める。
 *
 * - 対象が初めて見えたときに始める。見えないまま閉じたページは残さない
 * - 見えている / いないの切り替わりと、明示操作だけを残す。見えていた長さは分析のときに足す
 * - 30 分見えなかった・24 時間たった・ほかのタブが新しい訪問を始めたら、新しい訪問・新しいページ
 *   表示として始め直す。前の訪問とは結び付けない
 * - 送れなかった分は次に送り直す (同じ操作は Worker が 1 件にする)。訪問が使えないと言われたら、
 *   このページでは記録をやめる (止めた・全部消した・別の人になった)
 *
 * DOM・通信・保存には触らない。時刻と、訪問を取る・送る方法は引数で受ける。
 */

import {
  RESEARCH_LOG_MAX_BATCH,
  RESEARCH_LOG_MAX_PER_PAGE,
  RESEARCH_LOG_TIME_STEP_MS,
  VISIT_MAX_MS,
  newResearchLogId,
  type AppendResult,
  type ResearchLogEvent,
  type ResearchLogKind,
  type ResearchLogValues,
} from "@p5stage/shared";

import type { Visit } from "./visit";

export type Target = ResearchLogValues<"shown">["target"];

/** この端末のタブで共有する訪問。 */
export interface VisitStore {
  /** 続いている訪問を返す。無ければ始める。始められなければ `null`。 */
  acquire(now: number): Promise<Visit | null>;
  /**
   * 見えていることを記す。`same` はその訪問が続いている、`over` は終わった (始め直す)、
   * `gone` は捨てられた (ログアウトした。記録をやめる)。
   */
  touch(visit: Visit, now: number): "same" | "over" | "gone";
  discard(visit: Visit): void;
}

export interface LogRecorderDeps {
  readonly now: () => number;
  readonly visits: VisitStore;
  readonly tab: (visit: string) => string;
  /** 送る。届かなかったら `limited` と同じく送り直す。 */
  readonly send: (
    visit: string,
    events: readonly ResearchLogEvent[]
  ) => Promise<AppendResult>;
}

/** まだ通し番号も訪問も決まっていない操作。 */
interface Raw {
  readonly time: number;
  readonly kind: ResearchLogKind;
  readonly values: Readonly<Record<string, string>>;
}

/** 1 つの訪問の中の、1 つのページ表示。 */
interface Segment {
  readonly page: string;
  readonly raws: Raw[];
  readonly pending: ResearchLogEvent[];
  seq: number;
  visit: Visit | null;
}

export class LogRecorder {
  readonly #deps: LogRecorderDeps;
  readonly #open: ResearchLogValues<"open">;
  #segment: Segment | null = null;
  #visible: ReadonlySet<Target> = new Set();
  #stopped = false;
  #sending = false;

  constructor(open: ResearchLogValues<"open">, deps: LogRecorderDeps) {
    this.#open = open;
    this.#deps = deps;
  }

  /** 今見えている対象の全部を知らせる。何も見えなくなったら、残りを送る。 */
  setVisible(visible: ReadonlySet<Target>): void {
    if (this.#stopped) return;
    const before = this.#visible;
    if (visible.size > 0) this.#keep(before.size > 0);
    // `#keep` が始め直したら、見えているものは新しい表示で改めて残っている。
    const shown = this.#visible;
    for (const target of shown) {
      if (!visible.has(target)) this.#add("hidden", { target });
    }
    for (const target of visible) {
      if (!shown.has(target)) this.#add("shown", { target });
    }
    this.#visible = new Set(visible);
    if (visible.size === 0 && shown.size > 0) {
      this.#touch();
      this.flushNow();
    }
  }

  /** 明示操作。対象が見えていないときの操作は無い。 */
  operate<K extends "code" | "revision" | "remix" | "editor">(
    kind: K,
    values: ResearchLogValues<K>
  ): void {
    if (this.#stopped || this.#visible.size === 0) return;
    this.#add(kind, values as Raw["values"]);
  }

  /** 見えている間、定期的に呼ぶ。訪問の期限を確かめ、溜まった分を送る。 */
  async tick(): Promise<void> {
    if (this.#stopped) return;
    if (this.#visible.size > 0) this.#keep(true);
    await this.flush();
  }

  /** 溜まった分を送る。 */
  async flush(): Promise<void> {
    if (this.#sending) return;
    this.#sending = true;
    try {
      let segment = this.#segment;
      while (!this.#stopped && segment !== null && segment.pending.length > 0) {
        const batch = segment.pending.slice(0, RESEARCH_LOG_MAX_BATCH);
        const result = await this.#send(segment, batch);
        if (result === "closed") this.#stop(segment);
        if (result !== "open") return;
        // 送っている間に増えることはあっても、並びは変わらない。
        segment.pending.splice(0, batch.length);
        segment = this.#segment;
      }
    } finally {
      this.#sending = false;
    }
  }

  /** 閉じる・背面に回るとき。1 回で送りきれないときは、返事を待たずに残りを全部送る。 */
  flushNow(): void {
    const segment = this.#segment;
    if (this.#stopped || segment === null) return;
    const { pending } = segment;
    if (!this.#sending && pending.length <= RESEARCH_LOG_MAX_BATCH) {
      void this.flush();
      return;
    }
    for (let at = 0; at < pending.length; at += RESEARCH_LOG_MAX_BATCH) {
      void this.#send(segment, pending.slice(at, at + RESEARCH_LOG_MAX_BATCH));
    }
  }

  /** 訪問を続けるか、始め直す。`resumed` は、直前まで見えていたか。 */
  #keep(resumed: boolean): void {
    if (this.#segment === null) {
      this.#begin([]);
      return;
    }
    if (this.#segment.visit === null) return;
    const state = this.#touch();
    if (state === "gone") this.#stop(null);
    if (state === "over") this.#begin(resumed ? [...this.#visible] : []);
  }

  #touch(): "same" | "over" | "gone" {
    const visit = this.#segment?.visit;
    if (visit === null || visit === undefined) return "same";
    return this.#deps.visits.touch(visit, this.#deps.now());
  }

  #begin(visible: readonly Target[]): void {
    this.flushNow();
    const segment: Segment = {
      page: newResearchLogId(),
      raws: [],
      pending: [],
      seq: 0,
      visit: null,
    };
    this.#segment = segment;
    this.#add("open", this.#open);
    for (const target of visible) this.#add("shown", { target });
    void this.#deps.visits
      .acquire(this.#deps.now())
      .catch(() => null)
      .then((visit) => {
        if (this.#segment !== segment || this.#stopped) return;
        if (visit === null) {
          this.#stop(null);
          return;
        }
        segment.visit = visit;
        for (const raw of segment.raws.splice(0)) this.#number(segment, raw);
        // 訪問が決まる前に見えなくなっていたら、もう送る機会が無い。
        if (this.#visible.size === 0) this.flushNow();
      });
  }

  #add(kind: ResearchLogKind, values: Raw["values"]): void {
    const segment = this.#segment;
    if (segment === null || this.#stopped) return;
    const raw: Raw = { time: this.#deps.now(), kind, values };
    if (segment.visit === null) segment.raws.push(raw);
    else this.#number(segment, raw);
  }

  #number(segment: Segment, raw: Raw): void {
    const { visit } = segment;
    if (visit === null || segment.seq >= RESEARCH_LOG_MAX_PER_PAGE) return;
    const elapsed = Math.min(
      Math.max(raw.time - visit.startedAt, 0),
      VISIT_MAX_MS - 1
    );
    segment.pending.push({
      tab: this.#deps.tab(visit.id),
      page: segment.page,
      seq: segment.seq++,
      at: elapsed - (elapsed % RESEARCH_LOG_TIME_STEP_MS),
      kind: raw.kind,
      values: raw.values,
    });
  }

  async #send(
    segment: Segment,
    batch: readonly ResearchLogEvent[]
  ): Promise<AppendResult> {
    if (segment.visit === null) return "limited";
    try {
      return await this.#deps.send(segment.visit.id, batch);
    } catch {
      return "limited";
    }
  }

  #stop(closed: Segment | null): void {
    // 送っている間に始め直していたら、前の訪問が使えないだけ。
    if (closed !== null && closed !== this.#segment) return;
    this.#stopped = true;
    if (closed?.visit) this.#deps.visits.discard(closed.visit);
    this.#segment = null;
  }
}
