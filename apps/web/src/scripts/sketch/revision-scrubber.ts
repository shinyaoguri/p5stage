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
 *
 * 両端のボタンは、前後の節目 (編集の回の終わり・提出した版) へ飛ぶ (#915 / ADR 0915)。前の節目が
 * 並んでいる中に無ければ、見つかるまで左へ伸ばしてから飛ぶ。
 *
 * 作者のメモ (#1566 / ADR 1566) のある版では、見出しの場所にメモを出し、目盛りの下に点を打つ。
 */

import { NOTE_MAX_LENGTH } from "../../lib/sketches/note-text";
import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";
import {
  neighborMilestone,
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
  /** 前後の節目へ飛ぶボタン。HTML にあるものを使う (絵を JS に載せない — ADR 0149)。 */
  readonly #previous: HTMLButtonElement | null;
  readonly #next: HTMLButtonElement | null;
  /** メモを書くボタン。HTML にあるのは、メモを付けられる環境だけ。作者だと分かるまで隠しておく。 */
  readonly #noteButton: HTMLButtonElement | null;
  /** ボタンで飛んだ先の読み上げ。つまみにフォーカスが無いので、値の変化は読まれない。 */
  readonly #announcer: HTMLElement;
  readonly #ticks: HTMLElement;
  readonly #bubble: HTMLElement;
  readonly #bubbleTime: HTMLTimeElement;
  readonly #bubbleSha: HTMLElement;
  readonly #bubbleTag: HTMLElement;
  readonly #bubbleSubmission: HTMLElement;

  #timeline: ScrubEntry[];
  #codeTimer: ReturnType<typeof setTimeout> | null = null;
  #runTimer: ReturnType<typeof setTimeout> | null = null;
  /** 画面に出ている版。開けない版で止まったら、つまみをここへ戻す。 */
  #shown: string;
  /** 左の先にまだ版がありうるか。 */
  #more: boolean;
  /** 左の先を取っている最中。取れて左へ伸びたら true になる。 */
  #loadingOlder: Promise<boolean> | null = null;
  /** 左の先が最後に取れなかった時刻。 */
  #olderFailedAt: number | null = null;
  /** 開けなかった版で止まった (次に動かすまで見出しで知らせる)。 */
  #refused = false;
  /** 提出した版と、出した先の題。見る人が見られるものだけ (`setSubmissions`)。 */
  #submissions: ReadonlyMap<string, readonly string[]> = new Map();
  /** 閲覧者がつまみを動かした回数。前の節目を探している間に動かしたら、飛ぶのをやめる。 */
  #moves = 0;
  /** 前の節目を探して左へ伸ばせなかった (次に動かすまで見出しで知らせる)。 */
  #backFailed = false;
  /** 作者が引いた今のメモ。作者でなければ null で、並びに付いてきたものを出す (#1566)。 */
  #notes: Map<string, string> | null = null;
  /** 書いている最中のメモの欄。 */
  #noteForm: HTMLFormElement | null = null;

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
    this.#bubbleSubmission = document.createElement("span");
    this.#bubbleSubmission.className = "sketch-scrub-submission";
    this.#bubble.replaceChildren(
      this.#bubbleTime,
      this.#bubbleSha,
      this.#bubbleSubmission,
      this.#bubbleTag
    );

    this.#previous = host.querySelector('button[data-milestone="previous"]');
    this.#next = host.querySelector('button[data-milestone="next"]');
    this.#previous?.addEventListener("click", () => void this.#goBack());
    this.#next?.addEventListener("click", () => this.#goForward());
    this.#noteButton = host.querySelector("button[data-note-edit]");
    this.#announcer = document.createElement("span");
    this.#announcer.className = "sketch-scrub-announcer";
    this.#announcer.setAttribute("role", "status");

    track.replaceChildren(this.#ticks, this.#range, this.#bubble);
    const row = document.createElement("div");
    row.className = "sketch-scrub-row";
    for (const part of [this.#previous, track, this.#next]) {
      if (part !== null) row.appendChild(part);
    }
    host.replaceChildren(caption, row, this.#announcer);

    this.#layout();
    this.#setIndex(this.#indexOf(options.viewing));
    this.#updateCaption();
    host.hidden = false;

    window.addEventListener("popstate", () => this.#onPopState());
  }

  /** メモを付けられる環境か (#1566)。 */
  get takesNotes(): boolean {
    return this.#noteButton !== null;
  }

  /** 最新の版 (右端)。 */
  get head(): string {
    return this.#timeline[this.#timeline.length - 1]?.revision ?? "";
  }

  /** つまみが指している版。中身を取っている間は、画面に出ている版と違う。 */
  get pointed(): string | null {
    return this.#current();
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
    // 右へ足した分、左端が溢れて落ちた。落ちた版は、また左へ伸ばせば出る。
    if (timeline[0]?.revision !== this.#timeline[0]?.revision) {
      this.#more = this.#options.loadOlder !== undefined;
    }
    this.#timeline = [...timeline];
    this.#layout();
    this.#setIndex(
      follow ? this.#timeline.length - 1 : this.#indexOf(viewing ?? "")
    );
    this.#updateCaption();
  }

  /**
   * 提出した版の印を付ける (#915)。印は見る人によって違うので、HTML には無く後から届く。
   * 並んでいない (まだ読み込んでいない) 版のものは、左へ伸ばしたときに出る。
   */
  setSubmissions(
    submissions: Iterable<{ readonly revision: string; readonly title: string }>
  ): void {
    const byRevision = new Map<string, string[]>();
    for (const { revision, title } of submissions) {
      const titles = byRevision.get(revision);
      if (titles === undefined) byRevision.set(revision, [title]);
      else titles.push(title);
    }
    this.#submissions = byRevision;
    this.#layout();
    this.#describe();
  }

  /**
   * 作者がメモを書けるようにする (#1566 / ADR 1566)。`notes` は今のメモのすべて。
   *
   * 鉛筆を押すと見出しが入力欄になり、Enter か欄の外へ移ると保存する。Escape でやめる。
   * `save` は整えた文を返し、だめなら理由を持って投げる。
   */
  offerNotes(
    notes: Map<string, string>,
    save: (revision: string, note: string) => Promise<string>
  ): void {
    const button = this.#noteButton;
    if (button === null) return;
    this.#notes = notes;
    const head = document.createElement("div");
    head.className = "sketch-scrub-head";
    this.#host.insertBefore(head, this.#caption);
    head.appendChild(this.#caption);
    head.appendChild(button);
    button.addEventListener("click", () => this.#writeNote(head, save));
    this.#layout();
    this.#describe();
    this.#updateCaption();
  }

  #writeNote(
    head: HTMLElement,
    save: (revision: string, note: string) => Promise<string>
  ): void {
    const revision = this.#current();
    if (revision === null || this.#noteForm !== null) return;
    const before = this.#noteOf(revision) ?? "";
    const form = document.createElement("form");
    form.className = "sketch-note-form";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "field field-dense";
    input.maxLength = NOTE_MAX_LENGTH;
    input.enterKeyHint = "done";
    input.setAttribute("aria-label", t.note);
    input.value = before;
    const problem = document.createElement("p");
    problem.className = "sketch-note-problem";
    problem.setAttribute("role", "alert");
    form.appendChild(input);
    form.appendChild(problem);

    let saving = false;
    const close = (refocus: boolean): void => {
      if (this.#noteForm !== form) return;
      this.#noteForm = null;
      form.remove();
      head.hidden = false;
      this.#layout();
      this.#describe();
      this.#updateCaption();
      if (refocus) this.#noteButton?.focus();
    };
    const commit = async (refocus: boolean): Promise<void> => {
      if (saving || this.#noteForm !== form) return;
      if (input.value.trim() === before) return close(refocus);
      saving = true;
      input.readOnly = true;
      try {
        const saved = await save(revision, input.value);
        if (saved === "") this.#notes?.delete(revision);
        else this.#notes?.set(revision, saved);
        close(refocus);
      } catch (error) {
        // 書いた文を失わないよう、欄は開いたままにする。
        problem.textContent = error instanceof Error ? error.message : "";
      } finally {
        saving = false;
        input.readOnly = false;
      }
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void commit(true);
    });
    input.addEventListener("blur", () => void commit(false));
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing || saving) return;
      event.stopPropagation();
      close(true);
    });
    this.#noteForm = form;
    head.hidden = true;
    this.#host.insertBefore(form, head);
    input.focus();
  }

  #noteOf(revision: string): string | null {
    if (this.#notes !== null) return this.#notes.get(revision) ?? null;
    return this.entryOf(revision)?.note ?? null;
  }

  /** 最新の版へ戻す (帯の「最新の版へ」)。 */
  goToHead(): void {
    this.goTo(this.head);
  }

  /** その版へ動かす (履歴の一覧から選んだ — #712)。並んでいなければ最新へ。 */
  goTo(revision: string): void {
    this.#moved();
    this.#setIndex(this.#indexOf(revision));
    this.#picked();
    this.#maybeLoadOlder();
    this.#updateCaption();
    this.#commit(true);
  }

  /**
   * 前の節目へ飛ぶ。並んでいる中に無ければ、見つかるまで左へ伸ばす。いちばん古い版まで
   * 来ても無ければ、そこ (書き始め) へ飛ぶ。取れなければ動かず、見出しが知らせる。
   */
  async #goBack(): Promise<void> {
    this.#moved();
    const moves = this.#moves;
    for (;;) {
      const at = Number(this.#range.value);
      const target = neighborMilestone(
        this.#timeline,
        this.#submissions,
        at,
        -1
      );
      if (target !== null) return this.#jump(target);
      if (!this.#more) {
        if (at > 0) this.#jump(0);
        return;
      }
      const extended = await this.#loadOlder();
      if (moves !== this.#moves) return;
      if (!extended && this.#more) {
        this.#backFailed = true;
        this.#updateCaption();
        return;
      }
    }
  }

  /** 次の節目へ飛ぶ。右端 (最新) はいつも節目なので、並んでいる中に必ずある。 */
  #goForward(): void {
    const target = neighborMilestone(
      this.#timeline,
      this.#submissions,
      Number(this.#range.value),
      1
    );
    if (target !== null) this.#jump(target);
  }

  #jump(index: number): void {
    const revision = this.#timeline[index]?.revision;
    if (revision === undefined) return;
    this.goTo(revision);
    this.#announcer.textContent = this.#range.getAttribute("aria-valuetext");
  }

  /** 閲覧者が動かした。前の操作の知らせと、探している途中の節目を片付ける。 */
  #moved(): void {
    this.#moves += 1;
    this.#refused = false;
    this.#backFailed = false;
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
      }),
      ...this.#timeline.flatMap(({ revision }, index) => {
        if (!this.#submissions.has(revision)) return [];
        const mark = document.createElement("span");
        mark.className = "sketch-scrub-mark";
        mark.dataset.revision = revision;
        mark.style.setProperty(
          "--scrub-pos",
          String(scrubPosition(index, count))
        );
        return [mark];
      }),
      ...this.#timeline.flatMap(({ revision }, index) => {
        if (this.#noteOf(revision) === null) return [];
        const mark = document.createElement("span");
        mark.className = "sketch-scrub-note";
        mark.dataset.revision = revision;
        mark.style.setProperty(
          "--scrub-pos",
          String(scrubPosition(index, count))
        );
        return [mark];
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
    const entry = this.#timeline[Number(this.#range.value)];
    const note = entry === undefined ? null : this.#noteOf(entry.revision);
    let text: string = note ?? CAPTION.idle;
    if (this.#loadingOlder !== null) text = CAPTION.loading;
    else if (this.#refused) text = CAPTION.unavailable;
    else if (this.#olderFailedAt !== null && (atLeft || this.#backFailed)) {
      text = CAPTION.failed;
    } else if (
      note === null &&
      atLeft &&
      !this.#more &&
      this.#options.loadOlder !== undefined
    ) {
      text = CAPTION.end;
    }
    if (this.#caption.textContent !== text) this.#caption.textContent = text;
    // 長いメモは 2 行に詰める。触れるか、フォーカスを当てると全文が出る。
    const shown = note !== null && text === note;
    this.#caption.toggleAttribute("data-note", shown);
    if (shown) this.#caption.tabIndex = 0;
    else this.#caption.removeAttribute("tabindex");
    if (this.#noteButton !== null && this.#notes !== null) {
      const label = note === null ? t.addNote : t.editNote;
      this.#noteButton.setAttribute("aria-label", label);
      this.#noteButton.title = label;
      // Gist から取る古い版は p5stage が持っていないので、メモを付ける先が無い。
      this.#noteButton.hidden = entry === undefined || entry.source === "gist";
    }
    if (this.#loadingOlder !== null) this.#track.dataset.loading = "1";
    else delete this.#track.dataset.loading;
    this.#updateSkips();
  }

  /**
   * 行き先の無いボタンを押せない姿にする。`disabled` にはしない — 端に着いたとたんに
   * フォーカスが外れ、キーボードで戻る操作を続けられなくなる。
   */
  #updateSkips(): void {
    const at = Number(this.#range.value);
    this.#previous?.setAttribute(
      "aria-disabled",
      String(at === 0 && !this.#more)
    );
    this.#next?.setAttribute(
      "aria-disabled",
      String(at === this.#timeline.length - 1)
    );
  }

  /** つまみが左端に来た。まだ先がありうるなら左へ伸ばす。 */
  #maybeLoadOlder(): void {
    if (this.#more && Number(this.#range.value) === 0) void this.#loadOlder();
  }

  /**
   * 左端の版より古い版の一覧を取って左へ足す。伸びたら true。取っている最中なら、それを待つ。
   * 取れなかった直後は取り直さない。
   *
   * 取っている間も動かせる。取れたら並べ直し、つまみは**同じ版の上**に残す (位置は右へずれる)。
   */
  #loadOlder(): Promise<boolean> {
    if (this.#loadingOlder !== null) return this.#loadingOlder;
    const loadOlder = this.#options.loadOlder;
    const oldest = this.#timeline[0]?.revision;
    const failedJustNow =
      this.#olderFailedAt !== null &&
      Date.now() - this.#olderFailedAt < OLDER_RETRY_MS;
    if (loadOlder === undefined || oldest === undefined || failedJustNow) {
      return Promise.resolve(false);
    }

    const loading = loadOlder(oldest).then(
      (page) => {
        this.#loadingOlder = null;
        this.#olderFailedAt = null;
        const extended = this.#extend(oldest, page);
        this.#updateCaption();
        return extended;
      },
      () => {
        this.#loadingOlder = null;
        this.#olderFailedAt = Date.now();
        this.#updateCaption();
        return false;
      }
    );
    this.#loadingOlder = loading;
    this.#updateCaption();
    return loading;
  }

  /** `oldest` より古い版を左へ足す。伸びたら true。 */
  #extend(oldest: string, page: OlderPage): boolean {
    // 取っている間に作者が保存し、左端が溢れて落ちた。足すと間が抜けるので、今の左端から取り直す。
    if (this.#timeline[0]?.revision !== oldest) return true;
    const next = prependOlder(this.#timeline, page.entries);
    const extended = next.length > this.#timeline.length;
    // 何も足せなかったのに「まだある」と言われても、同じ左端で取り続けない。
    this.#more = page.more && extended;
    if (!extended) return false;
    const viewing = this.#current();
    this.#timeline = next;
    this.#layout();
    this.#setIndex(this.#indexOf(viewing ?? ""));
    this.#options.onExtend?.(this.#timeline);
    return true;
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
    // 提出した版では、SHA の代わりに出した先を言う (狭い幅で 1 行に収める)。
    const titles = this.#submissions.get(entry.revision);
    const submitted =
      titles === undefined
        ? null
        : t.submittedTo(titles.join(t.titleSeparator));
    this.#bubbleSubmission.textContent = submitted;
    this.#bubbleSubmission.hidden = submitted === null;
    this.#bubbleSha.hidden = submitted !== null;
    for (const mark of this.#ticks.querySelectorAll<HTMLElement>(
      ".sketch-scrub-mark, .sketch-scrub-note"
    )) {
      if (mark.dataset.revision === entry.revision) mark.dataset.current = "1";
      else delete mark.dataset.current;
    }
    this.#host.style.setProperty(
      "--scrub-pos",
      String(scrubPosition(index, this.#timeline.length))
    );
    const at = isHead ? t.latestAt(when) : when;
    this.#range.setAttribute(
      "aria-valuetext",
      [at, submitted, this.#noteOf(entry.revision)]
        .filter((part) => part !== null)
        .join(" ")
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
    this.#moved();
    this.#describe();
    this.#picked();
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
    this.#moved();
    this.#picked();
    this.#clearTimers();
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
    this.#moved();
    this.#setIndex(index);
    this.#updateCaption();
    this.#commit(false);
  }
}
