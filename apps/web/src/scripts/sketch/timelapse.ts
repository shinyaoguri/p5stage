/**
 * 書く過程の早送り (#1511 / ADR 1511)。版のシークバーの札 (`#sketch-scrub`) に再生ボタンを足す。
 *
 * 押すと、撮ってあった静止画 (ADR 0156 決定 5) を古い順に実行面へ重ねて流し、終わると動いている
 * 作品に戻る。その間、版のバーの代わりに、静止画を目盛りにして編集の回ごとに区切ったバーを出す。
 * 実行はやり直さず、下で動いたままにする。
 *
 * 閲覧者は押すまで何も取りに行かない (出せるかは HTML の `data-timelapse` が言う)。作者だけは
 * 開いたときに回の一覧を引き、つまみのある回を引っ込める目のボタンを出す。引っ込めた回は、作者が
 * 再生しても飛ばす (ほかの人に見える並びと同じ)。つまみを置けば見られ、戻せる。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { scrubUrl } from "../../lib/sketches/revision-scrub";
import {
  stillUrl,
  type TimelapseFrame,
  type TimelapseSession,
} from "../../lib/sketches/timelapse";
import {
  frameInterval,
  nextPlayable,
  playable,
  timelapseStops,
  type TimelapseStop,
} from "../../lib/sketches/timelapse-stops";
import { ICONS } from "../../lib/ui/icons";
import { pageLocale } from "../ui/page-locale";
import { showToast } from "../ui/toast";
import { formatForViewer } from "./revision-scrubber";

const t = sketchMessages(pageLocale());

/** 先に取っておくコマ数。 */
const PRELOAD = 4;
/** 最後のコマを見せておく長さ (ミリ秒)。 */
const LAST_HOLD_MS = 900;

function iconButton(className: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `sketch-lapse-button ${className}`;
  return button;
}

function setIcon(button: HTMLElement, icon: string, label: string): void {
  if (button.getAttribute("aria-label") === label) return;
  button.innerHTML = icon;
  button.setAttribute("aria-label", label);
  button.title = label;
}

async function fetchSessions(sketchId: string): Promise<TimelapseSession[]> {
  const response = await fetch(
    `/api/sketches/${encodeURIComponent(sketchId)}/sessions`
  );
  if (!response.ok) {
    throw new Error(`編集の回を取得できません (${String(response.status)})`);
  }
  return ((await response.json()) as { sessions: TimelapseSession[] }).sessions;
}

export class Timelapse {
  readonly #root: HTMLElement;
  readonly #sketchId: string;
  readonly #play = iconButton("sketch-lapse-play");
  readonly #eye = iconButton("sketch-lapse-eye");
  readonly #close = iconButton("sketch-lapse-close");
  readonly #track = document.createElement("div");
  readonly #segments = document.createElement("div");
  readonly #range = document.createElement("input");
  readonly #time = document.createElement("time");
  /** 実行面に重ねる静止画の器。 */
  readonly #screen = document.createElement("div");
  readonly #images = new Map<string, Promise<HTMLImageElement | null>>();

  #host: HTMLElement | null = null;
  #sessions: TimelapseSession[] | null = null;
  #stops: TimelapseStop[] = [];
  #own = false;
  #opening = false;
  #playing = false;
  /** 見せる要求の通し番号。遅れて届いた画像や、止めた後の次のコマを捨てる。 */
  #seq = 0;
  /** 引っ込める・戻すをした。版のバーと履歴が古いので、閉じるときに開き直す。 */
  #changed = false;

  constructor(root: HTMLElement, own: Promise<boolean>) {
    this.#root = root;
    this.#sketchId = root.dataset.sketchId ?? "";
    const host = root.querySelector<HTMLElement>("#sketch-scrub");
    if (host === null || root.querySelector("#stage") === null) return;
    this.#host = host;
    this.#build();
    if (root.dataset.timelapse !== undefined) this.#mount();
    void own.then((isOwn) => (isOwn ? this.#prepareOwner() : undefined));
  }

  #build(): void {
    this.#play.addEventListener("click", () => this.#onPlay());
    this.#eye.addEventListener("click", () => void this.#toggleHidden());
    this.#close.addEventListener("click", () => {
      this.#leave();
      this.#play.focus();
    });
    setIcon(this.#close, ICONS.close, t.lapseClose);

    this.#track.className = "sketch-lapse-track";
    this.#segments.className = "sketch-lapse-segments";
    this.#segments.setAttribute("aria-hidden", "true");
    this.#range.type = "range";
    this.#range.className = "sketch-lapse-range";
    this.#range.min = "0";
    this.#range.step = "1";
    this.#range.setAttribute("aria-label", t.lapsePosition);
    // 値が変わらない操作 (左端で Home・つまみを掴んだだけ) でも止める。
    this.#range.addEventListener("pointerdown", () => this.#pause());
    this.#range.addEventListener("keydown", (event) => {
      if (/^(Arrow|Page|Home|End)/.test(event.key)) this.#pause();
    });
    this.#range.addEventListener("input", () => {
      this.#pause();
      void this.#show(Number(this.#range.value));
    });
    this.#time.className = "sketch-scrub-bubble";
    this.#time.setAttribute("aria-hidden", "true");
    this.#track.replaceChildren(this.#segments, this.#range, this.#time);
    this.#screen.className = "sketch-lapse-screen";

    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!this.#isOpen) return;
      // 上に開いているもの (情報・メニュー) があれば、そちらが先に閉じる。
      if (document.querySelector("dialog[open], :popover-open") !== null)
        return;
      this.#leave();
    });
  }

  #mount(): void {
    if (this.#host === null || this.#play.isConnected) return;
    this.#syncButtons();
    this.#host.insertBefore(this.#play, this.#host.firstChild);
    this.#host.hidden = false;
  }

  /** 作者本人。静止画の無い回も引っ込められるので、回が 1 つでもあれば入口を出す。 */
  async #prepareOwner(): Promise<void> {
    this.#own = true;
    try {
      this.#setSessions(await fetchSessions(this.#sketchId));
    } catch {
      // 押したときにもう一度取る。
      return;
    }
    if (this.#stops.length > 0) this.#mount();
  }

  #setSessions(sessions: TimelapseSession[]): void {
    this.#sessions = sessions;
    this.#stops = timelapseStops(sessions);
  }

  get #isOpen(): boolean {
    return this.#root.dataset.lapse !== undefined;
  }

  get #index(): number {
    return Number(this.#range.value);
  }

  #onPlay(): void {
    if (this.#playing) this.#pause();
    else if (this.#isOpen) void this.#run();
    else void this.#open();
  }

  async #open(): Promise<void> {
    if (this.#opening) return;
    this.#opening = true;
    try {
      if (this.#sessions === null) {
        this.#setSessions(await fetchSessions(this.#sketchId));
      }
    } catch {
      showToast(t.lapseFailed, "error");
      return;
    } finally {
      this.#opening = false;
    }
    if (this.#stops.length === 0) {
      showToast(t.lapseFailed, "error");
      return;
    }

    this.#root.dataset.lapse = "1";
    this.#mount();
    for (const part of [
      this.#track,
      ...(this.#own ? [this.#eye] : []),
      this.#close,
    ]) {
      this.#host?.appendChild(part);
    }
    this.#range.max = String(this.#stops.length - 1);
    this.#layout();
    if (playable(this.#stops).length >= 2) {
      this.#range.value = "0";
      await this.#run();
      return;
    }
    // 流すものが無い (静止画の無い回だけ・全部引っ込めた)。いちばん新しい回から選べるようにする。
    await this.#show(this.#stops.length - 1);
  }

  /** 動いている作品へ戻る。 */
  #leave(): void {
    this.#playing = false;
    this.#seq += 1;
    if (this.#changed) {
      // 版の並びも履歴も変わった。見ていた版が引っ込んだかもしれないので、最新で開き直す。
      window.location.assign(scrubUrl(window.location.href, "", ""));
      return;
    }
    delete this.#root.dataset.lapse;
    this.#screen.replaceChildren();
    for (const part of [this.#track, this.#eye, this.#close, this.#screen]) {
      part.remove();
    }
    this.#syncButtons();
  }

  #pause(): void {
    if (!this.#playing) return;
    this.#playing = false;
    this.#syncButtons();
    // 次のコマへ進むのを取り消し、届く前だった 1 枚も含めて今の位置の絵で止める。
    void this.#show(this.#index);
  }

  /** つまみの位置から流す。引っ込めた回と静止画の無い回は飛ばす。 */
  async #run(): Promise<void> {
    let index = nextPlayable(this.#stops, this.#index);
    // 終わりで押したら最初から。
    if (index === null || index === this.#stops.length - 1) {
      index = nextPlayable(this.#stops, 0);
    }
    if (index === null) return;
    this.#playing = true;
    this.#syncButtons();
    const interval = frameInterval(
      playable(this.#stops).length,
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    for (let at: number | null = index; at !== null;) {
      const next = nextPlayable(this.#stops, at + 1);
      this.#preload(at);
      const seq = await this.#show(at);
      if (seq === null) return;
      await new Promise((resolve) =>
        setTimeout(resolve, next === null ? LAST_HOLD_MS : interval)
      );
      if (seq !== this.#seq) return;
      at = next;
    }
    this.#leave();
  }

  /** そのコマを見せる。後から別の要求が来たら null、見せたらその要求の番号。 */
  async #show(index: number): Promise<number | null> {
    const seq = (this.#seq += 1);
    const stop = this.#stops[index];
    if (stop === undefined) return null;
    this.#range.value = String(index);
    this.#describe();
    const image = stop.frame === null ? null : await this.#image(stop.frame);
    if (seq !== this.#seq) return null;
    this.#screen.replaceChildren(...(image === null ? [] : [image]));
    // 最初の 1 枚が届いてから重ねる (届くまで作品を見せたままにし、何も無い画面を挟まない)。
    if (!this.#screen.isConnected) {
      this.#root.querySelector("#stage")?.appendChild(this.#screen);
    }
    return seq;
  }

  #image(frame: TimelapseFrame): Promise<HTMLImageElement | null> {
    const url = stillUrl(this.#sketchId, frame);
    let image = this.#images.get(url);
    if (image === undefined) {
      const element = new Image();
      element.alt = "";
      element.src = url;
      // 取れない 1 枚のために止まらない。
      image = element.decode().then(
        () => element,
        () => null
      );
      this.#images.set(url, image);
    }
    return image;
  }

  #preload(from: number): void {
    let at: number | null = from;
    for (let i = 0; i < PRELOAD && at !== null; i += 1) {
      at = nextPlayable(this.#stops, at + 1);
      const frame = at === null ? null : (this.#stops[at]?.frame ?? null);
      if (frame !== null) void this.#image(frame);
    }
  }

  /** つまみのある回。 */
  get #session(): TimelapseSession | undefined {
    return this.#sessions?.[this.#stops[this.#index]?.session ?? -1];
  }

  /** 回ごとの区切り。 */
  #layout(): void {
    const count = this.#stops.length;
    this.#segments.replaceChildren(
      ...(this.#sessions ?? []).map((session, index) => {
        const from = this.#stops.findIndex((stop) => stop.session === index);
        const to = this.#stops.findLastIndex((stop) => stop.session === index);
        const segment = document.createElement("span");
        segment.className = "sketch-lapse-segment";
        // 隣の回との真ん中で切る。
        const edge = (at: number) =>
          String(Math.min(1, Math.max(0, at / Math.max(1, count - 1))));
        segment.style.setProperty("--from", edge(from - 0.5));
        segment.style.setProperty("--to", edge(count === 1 ? 1 : to + 0.5));
        if (session.hidden === true) segment.dataset.hidden = "1";
        return segment;
      })
    );
  }

  /** 時刻・読み上げの値・目のボタンを、つまみの位置に合わせる。 */
  #describe(): void {
    const stop = this.#stops[this.#index];
    if (stop === undefined) return;
    const when = formatForViewer(stop.at);
    const hidden = this.#session?.hidden === true;
    this.#time.dateTime = new Date(stop.at).toISOString();
    this.#time.textContent = when;
    this.#track.style.setProperty(
      "--scrub-pos",
      String(this.#index / Math.max(1, this.#stops.length - 1))
    );
    this.#range.setAttribute(
      "aria-valuetext",
      hidden ? t.lapseHidden(when) : when
    );
    this.#screen.toggleAttribute("data-empty", stop.frame === null);
    this.#syncButtons();
  }

  #syncButtons(): void {
    const plays = this.#sessions === null || playable(this.#stops).length >= 2;
    if (this.#playing) setIcon(this.#play, ICONS.pause, t.lapsePause);
    else if (plays) setIcon(this.#play, ICONS.play, t.lapsePlay);
    // 流すものが無い作者には、回を選ぶ入口として出す。
    else setIcon(this.#play, ICONS.visibility, t.lapseSessions);
    this.#play.hidden = this.#isOpen && !plays;

    const hidden = this.#session?.hidden === true;
    if (this.#eye.getAttribute("aria-pressed") !== String(hidden)) {
      this.#eye.innerHTML = hidden ? ICONS.hidden : ICONS.visibility;
      this.#eye.setAttribute("aria-label", t.lapseHide);
      this.#eye.title = t.lapseHide;
      this.#eye.setAttribute("aria-pressed", String(hidden));
    }
  }

  /** つまみのある回を引っ込める・戻す。 */
  async #toggleHidden(): Promise<void> {
    const session = this.#session;
    if (session?.seq === undefined || this.#eye.disabled) return;
    this.#pause();
    const hidden = session.hidden !== true;
    this.#eye.disabled = true;
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(this.#sketchId)}/sessions/${String(session.seq)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hidden }),
        }
      );
      if (!response.ok) throw new Error(String(response.status));
      this.#sessions = (this.#sessions ?? []).map((known) =>
        known === session ? { ...known, hidden } : known
      );
      this.#stops = timelapseStops(this.#sessions);
      this.#changed = true;
      this.#layout();
      this.#describe();
    } catch {
      showToast(t.lapseHideFailed, "error");
    } finally {
      this.#eye.disabled = false;
      this.#eye.focus();
    }
  }
}
