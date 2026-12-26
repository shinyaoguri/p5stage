/**
 * 作品ページの「履歴」のドロワー (#712 / ADR 0110 決定 3) を、版のシークバー (#399) に合わせる。
 *
 * 一覧は HTML に描いてあり、ただのリンクとして辿れる。シークバーが立つページでは、押すと
 * ページを移らずその場で版を差し替え、今見ている版の印と「最新」の札を追従させる。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";
import { scrubUrl, type ScrubEntry } from "../../lib/sketches/revision-scrub";
import { formatForViewer } from "./revision-scrubber";

const t = sketchMessages(pageLocale());

export class HistoryList {
  readonly #list: HTMLElement;

  constructor(list: HTMLElement, onSelect: (revision: string) => void) {
    this.#list = list;
    list.addEventListener("click", (event) => {
      // 別のタブで開く押し方は、リンクのまま通す。
      if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
      if (event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const revision =
        target.closest<HTMLElement>("a[data-revision]")?.dataset.revision;
      if (revision === undefined) return;
      event.preventDefault();
      onSelect(revision);
    });
  }

  /** 見ている版が変わった・作者が保存して版が増えた。並びは新しい順。 */
  render(timeline: readonly ScrubEntry[], viewing: string, head: string): void {
    const known = new Map<string, HTMLElement>();
    for (const item of this.#list.children) {
      const link = item.querySelector<HTMLElement>("a[data-revision]");
      if (link?.dataset.revision !== undefined) {
        known.set(link.dataset.revision, item as HTMLElement);
      }
    }
    // 並びが変わっていなければ作り直さない (フォーカスを奪わない)。
    for (const [index, entry] of [...timeline].reverse().entries()) {
      const item = known.get(entry.revision) ?? historyItem(entry);
      if (this.#list.children[index] !== item) {
        this.#list.insertBefore(item, this.#list.children[index] ?? null);
      }
      const link = item.querySelector("a");
      if (link === null) continue;
      // HTML と同じく、オリジンの無い形で書く。
      const url = new URL(scrubUrl(window.location.href, entry.revision, head));
      link.href = `${url.pathname}${url.search}`;
      if (entry.revision === viewing) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
      const tag = link.querySelector(".sketch-history-tag");
      if (entry.revision !== head) tag?.remove();
      else if (tag === null) {
        const latest = document.createElement("span");
        latest.className = "sketch-history-tag";
        latest.textContent = t.latest;
        link.appendChild(latest);
      }
    }
    // 上限から溢れた古い版 (シークバーの並びと同じだけ残す)。
    while (this.#list.children.length > timeline.length) {
      this.#list.lastElementChild?.remove();
    }
  }
}

/** 1 行。HTML (`pages/@[login]/[id].astro`) と同じ形。 */
function historyItem(entry: ScrubEntry): HTMLElement {
  const item = document.createElement("li");
  item.className = "sketch-history-item";
  const link = document.createElement("a");
  link.dataset.revision = entry.revision;
  link.dataset.createdAt = String(entry.createdAt);
  const time = document.createElement("time");
  time.dateTime = new Date(entry.createdAt).toISOString();
  time.textContent = formatForViewer(entry.createdAt);
  const sha = document.createElement("code");
  sha.textContent = entry.revision.slice(0, 7);
  link.appendChild(time);
  link.appendChild(sha);
  item.appendChild(link);
  return item;
}
