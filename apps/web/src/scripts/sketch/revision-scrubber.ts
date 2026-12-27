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
 * - 一度取った版は覚えておく (`RevisionCache` — 差し替え側が持つ。直近に使った版を
 *   件数と容量の上限まで — #912 / ADR 0142)
 * - 実行し直すのは、離したときか、止まってしばらく経ったとき (`RUN_DELAY_MS`)。
 *   目盛りを通るたびに p5 を最初から走らせると重く、画面もちらつく
 *
 * 差し替えそのもの (取得・コード領域・実行) は `SketchView` が持ち、ここは
 * **どの版をいつ見せるか**と URL (`pushState` / `popstate`) を持つ。
 *
 * 最初に並ぶのは SSR の最新 20 件 (ADR 0062)。**つまみが左端に来たら、さらに古い版の一覧を
 * 取りに行って左へ伸ばす** (#702 / ADR 0109 決定 6)。取るのは一覧 (SHA と時刻) だけで、
 * 中身は今までどおり止まった位置の版だけ取る。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";
import {
  prependOlder,
  revisionFromSearch,
  scrubPosition,
  scrubTicks,
  scrubUrl,
  type ScrubEntry,
} from "../../lib/sketches/revision-scrub";
import { formatDateTime } from "../../lib/time/date-time";

const t = sketchMessages(pageLocale());

/** 止まってからコード領域を差し替えるまで。通り過ぎた目盛りの版は取らない。 */
const CODE_DELAY_MS = 120;
/** 止まってから実行し直すまで (離せばすぐ)。 */
const RUN_DELAY_MS = 350;
/** 古い版の一覧が取れなかったあと、左端に来ても取り直さない間。GitHub の障害や制限を叩き続けない。 */
const OLDER_RETRY_MS = 30_000;

/** 見出し。左端の先の読み込みの様子と、開けなかった版をここで知らせる (読み上げもする)。 */
const CAPTION = {
  idle: t.history,
  loading: t.scrubLoading,
  failed: t.scrubFailed,
  end: t.scrubEnd,
  unavailable: t.scrubUnavailable,
} as const;

/** その版を見せた結果。 */
export type ShowResult =
  /** 画面に出した。 */
  | "shown"
  /** 後から来た別の要求に追い越されて出さなかった。 */
  | "superseded"
  /** 今は開けない (GitHub から取れない — ADR 0109)。前の版のまま留まる。 */
  | "unavailable";

/** 左端の先から取れた古い版。 */
export interface OlderPage {
  /** 新しい順 (一覧 API の並び)。 */
  readonly entries: readonly ScrubEntry[];
  /** さらに古い版がありうるか。 */
  readonly more: boolean;
}

export interface RevisionScrubberOptions {
  /** 古い → 新しい。右端が最新 (`scrubTimeline` が保証する)。 */
  readonly timeline: readonly ScrubEntry[];
  /** 今画面に出ている版。 */
  readonly viewing: string;
  /**
   * その版を見せる。`run` なら実行もし直す。
   *
   * **取れなかったら投げる** (呼び出し側が普通の遷移に落とす)。今は開けないだけなら
   * `unavailable` で、つまみを見せている版へ戻す。
   */
  show(revision: string, run: boolean): Promise<ShowResult>;
  /**
   * `before` より古い版の一覧を取る (#702)。取れなければ投げる。無ければ左へは伸ばさない。
   */
  loadOlder?(before: string): Promise<OlderPage>;
  /** 左の先にまだ版がありうるか (最初の値)。実際の有無は最初の取得が答える。 */
  readonly moreOlder?: boolean;
  /** 左へ伸ばした (並びが変わった)。履歴の一覧などを合わせる。 */
  onExtend?(timeline: readonly ScrubEntry[]): void;
  /**
   * 閲覧者が版を選んだ (つまみを動かした・履歴の一覧から選んだ — 研究用の統計 #826)。
   * 「戻る」「進む」と作者の保存への追従は選んだことにしない。
   */
  onPick?(revision: string): void;
}

/** 閲覧者のタイムゾーン (ブラウザの設定) で時刻を描く (#230 と同じ書式)。 */
export function formatForViewer(epochMs: number): string {
  return formatDateTime(
    epochMs,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    pageLocale()
  );
}

export class RevisionScrubber {
  readonly #host: HTMLElement;
  readonly #options: RevisionScrubberOptions;
  readonly #caption: HTMLElement;
  readonly #track: HTMLElement;
  readonly #range: HTMLInputElement;
  readonly #ticks: HTMLElement;
  readonly #bubble: HTMLElement;
  readonly #bubbleTime: HTMLTimeElement;
  readonly #bubbleSha: HTMLElement;
  readonly #bubbleTag: HTMLElement;

  #timeline: ScrubEntry[];
  #codeTimer: ReturnType<typeof setTimeout> | null = null;
  #runTimer: ReturnType<typeof setTimeout> | null = null;
  /** 画面に出ている版。開けない版で止まったら、つまみをここへ戻す。 */
  #shown: string;
  /** 左の先にまだ版がありうるか。 */
  #more: boolean;
  /** 左の先を取っている最中。 */
  #loadingOlder = false;
  /** 左の先が最後に取れなかった時刻。 */
  #olderFailedAt: number | null = null;
  /** 開けなかった版で止まった (次に動かすまで見出しで知らせる)。 */
  #refused = false;

  constructor(host: HTMLElement, options: RevisionScrubberOptions) {
    this.#host = host;
    this.#options = options;
    this.#timeline = [...options.timeline];
    this.#shown = options.viewing;
    this.#more = options.loadOlder !== undefined && options.moreOlder !== false;

    const caption = document.createElement("p");
    caption.className = "sketch-scrub-caption";
    caption.setAttribute("aria-live", "polite");
    caption.textContent = CAPTION.idle;
    this.#caption = caption;

    const track = document.createElement("div");
    track.className = "sketch-scrub-track";
    this.#track = track;

    this.#ticks = document.createElement("div");
    this.#ticks.className = "sketch-scrub-ticks";
    this.#ticks.setAttribute("aria-hidden", "true");

    this.#range = document.createElement("input");
    this.#range.type = "range";
    this.#range.className = "sketch-scrub-range";
    this.#range.min = "0";
    this.#range.step = "1";
    this.#range.setAttribute("aria-label", t.revision);
    this.#range.addEventListener("input", () => this.#onInput());
    this.#range.addEventListener("change", () => this.#onChange());

    this.#bubble = document.createElement("div");
    this.#bubble.className = "sketch-scrub-bubble";
    this.#bubble.setAttribute("aria-hidden", "true");
    this.#bubbleTime = document.createElement("time");
    this.#bubbleSha = document.createElement("code");
    this.#bubbleTag = document.createElement("span");
    this.#bubbleTag.className = "sketch-scrub-tag";
    this.#bubbleTag.textContent = t.latest;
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

  /** 並んでいるその版 (時刻と出どころ)。並んでいなければ null。 */
  entryOf(revision: string): ScrubEntry | null {
    return this.#timeline.find((entry) => entry.revision === revision) ?? null;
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
    this.#updateCaption();
  }

  /** 最新の版へ戻す (帯の「最新の版へ」)。 */
  goToHead(): void {
    this.goTo(this.head);
  }

  /** その版へ動かす (履歴の一覧から選んだ — #712)。並んでいなければ最新へ。 */
  goTo(revision: string): void {
    this.#setIndex(this.#indexOf(revision));
    this.#picked();
    this.#refused = false;
    this.#maybeLoadOlder();
    this.#updateCaption();
    this.#commit(true);
  }

  /** 閲覧者がつまみの位置の版を選んだ。 */
  #picked(): void {
    const revision = this.#current();
    if (revision !== null) this.#options.onPick?.(revision);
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
    // 右端は最新で、いつも回の終わり。境目になるのはその手前まで。
    const ends = this.#timeline.flatMap((entry, index) =>
      entry.sessionEnd === true && index < count - 1 ? [index] : []
    );
    this.#ticks.replaceChildren(
      ...scrubTicks(count, ends).map(({ position, sessionEnd }) => {
        const tick = document.createElement("span");
        tick.className = "sketch-scrub-tick";
        if (sessionEnd) tick.dataset.sessionEnd = "1";
        tick.style.setProperty("--scrub-pos", String(position));
        return tick;
      })
    );
  }

  #setIndex(index: number): void {
    this.#range.value = String(index);
    this.#describe();
  }

  /** 見出しを今の様子に合わせる。左端の先の知らせは、つまみが左端にあるときだけ出す。 */
  #updateCaption(): void {
    const atLeft = Number(this.#range.value) === 0;
    let text: string = CAPTION.idle;
    if (this.#loadingOlder) text = CAPTION.loading;
    else if (this.#refused) text = CAPTION.unavailable;
    else if (atLeft && this.#olderFailedAt !== null) text = CAPTION.failed;
    else if (atLeft && !this.#more && this.#options.loadOlder !== undefined) {
      text = CAPTION.end;
    }
    if (this.#caption.textContent !== text) this.#caption.textContent = text;
    if (this.#loadingOlder) this.#track.dataset.loading = "1";
    else delete this.#track.dataset.loading;
  }

  /**
   * つまみが左端に来た。まだ先がありうるなら、左端の版より古い版の一覧を取って左へ足す。
   *
   * 取っている間も動かせる。取れたら並べ直し、つまみは**同じ版の上**に残す (位置は右へずれる)。
   */
  #maybeLoadOlder(): void {
    const loadOlder = this.#options.loadOlder;
    if (loadOlder === undefined || !this.#more || this.#loadingOlder) return;
    if (Number(this.#range.value) !== 0) return;
    if (
      this.#olderFailedAt !== null &&
      Date.now() - this.#olderFailedAt < OLDER_RETRY_MS
    ) {
      return;
    }
    const oldest = this.#timeline[0]?.revision;
    if (oldest === undefined) return;

    this.#loadingOlder = true;
    this.#updateCaption();
    loadOlder(oldest).then(
      (page) => {
        this.#loadingOlder = false;
        this.#olderFailedAt = null;
        const next = prependOlder(this.#timeline, page.entries);
        // 何も足せなかったのに「まだある」と言われても、同じ左端で取り続けない。
        this.#more = page.more && next.length > this.#timeline.length;
        if (next.length > this.#timeline.length) {
          const viewing = this.#current();
          this.#timeline = next;
          this.#layout();
          this.#setIndex(this.#indexOf(viewing ?? ""));
          this.#options.onExtend?.(this.#timeline);
        }
        this.#updateCaption();
      },
      () => {
        this.#loadingOlder = false;
        this.#olderFailedAt = Date.now();
        this.#updateCaption();
      }
    );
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
      isHead ? t.latestAt(when) : when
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
    this.#picked();
    this.#refused = false;
    this.#maybeLoadOlder();
    this.#updateCaption();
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
    this.#picked();
    this.#clearTimers();
    this.#refused = false;
    this.#maybeLoadOlder();
    this.#updateCaption();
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
      (result) => {
        if (result === "unavailable") {
          this.#refuse(revision);
          return;
        }
        if (result !== "shown") return;
        this.#shown = revision;
        if (!push) return;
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

  /**
   * 今は開けない版で止まった。前の版のまま留まり、つまみもそこへ戻して見出しで知らせる
   * (遷移しても同じ理由で開けない)。
   */
  #refuse(revision: string): void {
    this.#clearTimers();
    if (this.#current() === revision)
      this.#setIndex(this.#indexOf(this.#shown));
    this.#refused = true;
    this.#updateCaption();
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
