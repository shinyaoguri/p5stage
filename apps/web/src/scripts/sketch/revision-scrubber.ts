/**
 * 作品ページの版のシークバー (#399 / ADR 0062)。
 *
 * 履歴 (SSR のただのリンク) を、ストリートビューの「過去の画像」のようなスライダーに
 * 置き換える。つまみを動かすと**ページを遷移せずに**コードとプレビューだけが入れ替わる。
 * JS が動かなければ、今までどおり履歴のリンクで遷移する。
 *
 * 取りに行く回数を抑えるのがここの役目の半分 (ADR 0062)。
 *
 * - 目盛りを通り過ぎただけでは取らない。**止まった位置だけ** (`CODE_DELAY_MS`)
 * - 一度取った版は覚えておく (`RevisionCache` — 差し替え側が持つ)
 * - 実行し直すのは、離したときか、止まってしばらく経ったとき (`RUN_DELAY_MS`)。
 *   目盛りを通るたびに p5 を最初から走らせると重く、画面もちらつく
 *
 * 差し替えそのもの (取得・コード領域・実行) は `SketchView` が持ち、ここは
 * **どの版をいつ見せるか**と URL (`pushState` / `popstate`) を持つ。
 */

import {
  revisionFromSearch,
  scrubPosition,
  scrubUrl,
  type ScrubEntry,
} from "../../lib/sketches/revision-scrub";
import { formatDateTime } from "../../lib/time/date-time";

/** 止まってからコード領域を差し替えるまで。通り過ぎた目盛りの版は取らない。 */
const CODE_DELAY_MS = 120;
/** 止まってから実行し直すまで (離せばすぐ)。 */
const RUN_DELAY_MS = 350;

export interface RevisionScrubberOptions {
  /** 古い → 新しい。右端が最新 (`scrubTimeline` が保証する)。 */
  readonly timeline: readonly ScrubEntry[];
  /** 今画面に出ている版。 */
  readonly viewing: string;
  /**
   * その版を見せる。`run` なら実行もし直す。
   *
   * 画面に出したら true、後から来た別の要求に追い越されて出さなかったら false。
   * **取れなかったら投げる** (呼び出し側が普通の遷移に落とす)。
   */
  show(revision: string, run: boolean): Promise<boolean>;
}

/** 閲覧者のタイムゾーン (ブラウザの設定) で時刻を描く (#230 と同じ書式)。 */
export function formatForViewer(epochMs: number): string {
  return formatDateTime(
    epochMs,
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}

export class RevisionScrubber {
  readonly #host: HTMLElement;
  readonly #options: RevisionScrubberOptions;
  readonly #range: HTMLInputElement;
  readonly #ticks: HTMLElement;
  readonly #bubble: HTMLElement;
  readonly #bubbleTime: HTMLTimeElement;
  readonly #bubbleSha: HTMLElement;
  readonly #bubbleTag: HTMLElement;

  #timeline: ScrubEntry[];
  #codeTimer: ReturnType<typeof setTimeout> | null = null;
  #runTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: HTMLElement, options: RevisionScrubberOptions) {
    this.#host = host;
    this.#options = options;
    this.#timeline = [...options.timeline];

    const caption = document.createElement("p");
    caption.className = "sketch-scrub-caption";
    caption.textContent = "履歴";

    const track = document.createElement("div");
    track.className = "sketch-scrub-track";

    this.#ticks = document.createElement("div");
    this.#ticks.className = "sketch-scrub-ticks";
    this.#ticks.setAttribute("aria-hidden", "true");

    this.#range = document.createElement("input");
    this.#range.type = "range";
    this.#range.className = "sketch-scrub-range";
    this.#range.min = "0";
    this.#range.step = "1";
    this.#range.setAttribute("aria-label", "表示する版");
    this.#range.addEventListener("input", () => this.#onInput());
    this.#range.addEventListener("change", () => this.#onChange());

    this.#bubble = document.createElement("div");
    this.#bubble.className = "sketch-scrub-bubble";
    this.#bubble.setAttribute("aria-hidden", "true");
    this.#bubbleTime = document.createElement("time");
    this.#bubbleSha = document.createElement("code");
    this.#bubbleTag = document.createElement("span");
    this.#bubbleTag.className = "sketch-scrub-tag";
    this.#bubbleTag.textContent = "最新";
    this.#bubble.replaceChildren(
      this.#bubbleTime,
      this.#bubbleSha,
      this.#bubbleTag
    );

    track.replaceChildren(this.#ticks, this.#range, this.#bubble);
    host.replaceChildren(caption, track);

    this.#layout();
    this.#setIndex(this.#indexOf(options.viewing));
    host.hidden = false;

    window.addEventListener("popstate", () => this.#onPopState());
  }

  /** 最新の版 (右端)。 */
  get head(): string {
    return this.#timeline[this.#timeline.length - 1]?.revision ?? "";
  }

  /** その版のコピーを取った時刻。並んでいなければ null。 */
  createdAtOf(revision: string): number | null {
    return (
      this.#timeline.find((entry) => entry.revision === revision)?.createdAt ??
      null
    );
  }

  /**
   * 作者が保存して版が進んだ。右端に足す。
   *
   * `follow` (最新を見ていた) ならつまみも右端へ寄せる。画面の差し替えは呼び出し側が
   * 済ませている。過去の版を見ている人のつまみは動かさない (ADR 0017)。
   */
  setTimeline(timeline: readonly ScrubEntry[], follow: boolean): void {
    const viewing = this.#current();
    this.#timeline = [...timeline];
    this.#layout();
    this.#setIndex(
      follow ? this.#timeline.length - 1 : this.#indexOf(viewing ?? "")
    );
  }

  /** 最新の版へ戻す (帯の「最新の版へ」)。 */
  goToHead(): void {
    this.goTo(this.head);
  }

  /** その版へ動かす (履歴の一覧から選んだ — #712)。並んでいなければ最新へ。 */
  goTo(revision: string): void {
    this.#setIndex(this.#indexOf(revision));
    this.#commit(true);
  }

  #indexOf(revision: string): number {
    const index = this.#timeline.findIndex(
      (entry) => entry.revision === revision
    );
    return index === -1 ? this.#timeline.length - 1 : index;
  }

  #current(): string | null {
    return this.#timeline[Number(this.#range.value)]?.revision ?? null;
  }

  /** 目盛りを並べ直す。 */
  #layout(): void {
    const count = this.#timeline.length;
    this.#range.max = String(count - 1);
    this.#ticks.replaceChildren(
      ...this.#timeline.map((_, index) => {
        const tick = document.createElement("span");
        tick.className = "sketch-scrub-tick";
        tick.style.setProperty(
          "--scrub-pos",
          String(scrubPosition(index, count))
        );
        return tick;
      })
    );
  }

  #setIndex(index: number): void {
    this.#range.value = String(index);
    this.#describe();
  }

  /** 吹き出しと読み上げの値を今のつまみの位置に合わせる。 */
  #describe(): void {
    const index = Number(this.#range.value);
    const entry = this.#timeline[index];
    if (entry === undefined) return;

    const isHead = index === this.#timeline.length - 1;
    const when = formatForViewer(entry.createdAt);
    this.#bubbleTime.dateTime = new Date(entry.createdAt).toISOString();
    this.#bubbleTime.textContent = when;
    this.#bubbleSha.textContent = entry.revision.slice(0, 7);
    this.#bubbleTag.hidden = !isHead;
    this.#host.style.setProperty(
      "--scrub-pos",
      String(scrubPosition(index, this.#timeline.length))
    );
    this.#range.setAttribute(
      "aria-valuetext",
      isHead ? `${when} (最新)` : when
    );
  }

  #clearTimers(): void {
    if (this.#codeTimer !== null) clearTimeout(this.#codeTimer);
    if (this.#runTimer !== null) clearTimeout(this.#runTimer);
    this.#codeTimer = null;
    this.#runTimer = null;
  }

  /** つまみが動いている。吹き出しはすぐ、中身は止まってから。 */
  #onInput(): void {
    this.#describe();
    this.#clearTimers();
    this.#codeTimer = setTimeout(() => {
      this.#codeTimer = null;
      this.#load(false, false);
    }, CODE_DELAY_MS);
    this.#runTimer = setTimeout(() => {
      this.#runTimer = null;
      this.#commit(true);
    }, RUN_DELAY_MS);
  }

  /** 離した (キーボードなら 1 段動かした)。待たずに実行まで済ませる。 */
  #onChange(): void {
    this.#clearTimers();
    this.#commit(true);
  }

  /** 実行まで済ませ、`push` なら URL も揃える (「戻る」1 回で直前の版へ)。 */
  #commit(push: boolean): void {
    this.#clearTimers();
    this.#load(true, push);
  }

  #load(run: boolean, push: boolean): void {
    const revision = this.#current();
    if (revision === null) return;
    const head = this.head;

    this.#options.show(revision, run).then(
      (shown) => {
        if (!shown || !push) return;
        const href = scrubUrl(window.location.href, revision, head);
        if (href !== window.location.href) {
          window.history.pushState(window.history.state, "", href);
        }
      },
      () => {
        // 取れなかった。普通の遷移に落とせば、サーバが事情 (無い・コピーが残っていない)
        // をそのまま出す。
        window.location.assign(scrubUrl(window.location.href, revision, head));
      }
    );
  }

  /** 「戻る」「進む」。URL が指す版へつまみを戻す (URL は書き換えない)。 */
  #onPopState(): void {
    const revision = revisionFromSearch(window.location.search) ?? this.head;
    const index = this.#timeline.findIndex(
      (entry) => entry.revision === revision
    );
    // 並んでいない版 (上限から溢れた古い版など) はページごと開き直す。
    if (index === -1) {
      window.location.reload();
      return;
    }
    this.#setIndex(index);
    this.#commit(false);
  }
}
