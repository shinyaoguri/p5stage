/**
 * エディタの「作品」のタブのうち、サムネイルと作品のデータ・行き先・削除 (#712 / ADR 0110 決定 3、
 * #1275)。マークアップは components/EditorInspector.astro で、開いた作品の値をここから埋める。
 *
 * 行の見出しと表記は作品ページと同じ `lib/sketches/sketch-about.ts` から引く。名前・公開範囲・AI の
 * 関与は同じタブの入力欄が見せるので、ここには並べない。保存前だけは公開範囲も出す — 保存すると
 * 何になるかを、保存する前に読める。
 *
 * サムネイル (#891 / ADR 0135) は今の 1 枚 (無ければ空の枠) を小さく出し、押すと実行プレビューが
 * 撮影モードになる (`thumbnail-capture.ts`)。入れないときは押せず、押そうとすると理由を出す。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale, pagePath } from "../ui/page-locale";
import "../../styles/sketch-info-panel.css";

import { sketchPermalink } from "../../lib/sketches/content";
import type { Visibility } from "../../lib/sketches/sketch";
import {
  sketchByline,
  sketchFacts,
  type SketchAbout,
  type SketchAboutParent,
  type SketchFact,
} from "../../lib/sketches/sketch-about";
import { formatDateTime } from "../../lib/time/date-time";
import { makeMenuItem } from "../ui/menu";
import { SketchEditDrawer } from "./sketch-edit-drawer";
import type { SketchInfo, SketchInfoPanelOptions } from "./sketch-info";

const saving = savingMessages(pageLocale());

const t = sketchMessages(pageLocale());

/** 作品の行のうち、開いた作品の応答から来るもの (保存前の作品は null)。 */
export interface SketchAboutSource {
  readonly ownerLogin: string | null;
  readonly updatedAt: number | null;
  readonly parent: SketchAboutParent | null;
}

export interface EditorInfoPanelOptions extends SketchInfoPanelOptions {
  /** 保存前の作品の公開範囲 (保存したときに受け取る設定の既定)。 */
  getDefaultVisibility(): Visibility;
  /** 作品が使っているアセットの数 (編集のドロワーの断り — #395)。 */
  getAssetCount(): number;
  revealWork(): void;
  /** 保存前の下書きを捨てて新しく書き始める (確認から移動までページ側が持つ)。 */
  onDiscardDraft(): void;
  /** 作品を消す (確認から送信までページ側が持つ)。 */
  onDelete(): void;
  /** 保存済みの最新版を ZIP で取り出す (#1170 — `sketch-download.ts`)。 */
  onDownload(): void;
  /** 「サムネイル」を押した (撮影モードの出入り — #891)。 */
  onThumbnail(): void;
}

/** 「サムネイル」の行の見え方 (#891 / ADR 0135)。 */
export interface ThumbnailRowView {
  /** 今の 1 枚の URL。無ければ null (空の枠)。 */
  readonly url: string | null;
  /** 撮影モードに入れない理由。入れるなら null。 */
  readonly reason: string | null;
  /** 撮影モードの間か。 */
  readonly active: boolean;
}

export interface InfoPanelElements {
  readonly panel: HTMLElement;
  readonly drawer: HTMLElement;
  readonly thumbnail: HTMLElement;
  readonly thumbnailNote: HTMLElement;
}

export class EditorInfoPanel {
  readonly #options: EditorInfoPanelOptions;
  readonly #panel: HTMLElement;
  readonly #drawer: SketchEditDrawer;
  readonly #thumbnail: HTMLElement;
  readonly #thumbnailButton: HTMLButtonElement;
  readonly #thumbnailImage: HTMLImageElement;
  readonly #thumbnailNote: HTMLElement;

  #source: SketchAboutSource = {
    ownerLogin: null,
    updatedAt: null,
    parent: null,
  };
  #saved = false;
  /** 撮れない理由を見せているか (押せないサムネイルを押した後)。 */
  #thumbnailReasonShown = false;

  constructor(elements: InfoPanelElements, options: EditorInfoPanelOptions) {
    this.#options = options;
    this.#panel = elements.panel;
    this.#drawer = new SketchEditDrawer(elements.drawer, {
      onSave: (changed) => options.onSave(changed),
      getAssetCount: () => options.getAssetCount(),
    });

    this.#thumbnail = elements.thumbnail;
    this.#thumbnailNote = elements.thumbnailNote;
    this.#thumbnailButton = elements.thumbnail.querySelector("button")!;
    this.#thumbnailImage = elements.thumbnail.querySelector("img")!;
    this.#thumbnailButton.addEventListener("click", () =>
      options.onThumbnail()
    );
    // 押せない間のボタンは押下を器へ通す (CSS)。理由はそのときに見せる。
    this.#thumbnail.addEventListener("click", () => {
      if (!this.#thumbnailButton.disabled) return;
      this.#thumbnailReasonShown = true;
      this.#thumbnailNote.removeAttribute("data-quiet");
    });
    this.setThumbnail({ url: null, reason: null, active: false });

    this.#find("#sketch-info-discard").addEventListener("click", () => {
      options.onDiscardDraft();
    });

    // 退避の ZIP (#1170 / ADR 1170)。作品への行き先 (履歴・関連作品・Gist) と同じ節に置き、
    // 保存した作品でだけ節ごと見せる。
    const download = makeMenuItem({
      id: "sketch-download",
      icon: "download",
      label: saving.download,
      onClick: () => {
        options.onDownload();
      },
    });
    this.#find("#sketch-info-links").insertBefore(
      download,
      this.#find("#sketch-danger")
    );

    const remove = makeMenuItem({
      id: "sketch-delete-button",
      icon: "trash",
      label: t.delete,
      onClick: () => {
        options.onDelete();
      },
    });
    this.#find("#sketch-danger").appendChild(remove);

    this.#render();
  }

  /** 書き先 (器) があるかどうか。保存の状態が変わるたびにページから呼ばれる。 */
  setSaved(saved: boolean): void {
    if (this.#saved === saved) return;
    this.#saved = saved;
    this.#drawer.setSaved(saved);
    this.#render();
  }

  /** 説明・タグ・AI の関与。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#drawer.setInfo({ ...info, tags: [...info.tags] });
  }

  /** 作品の情報の残りを送り、返事を待つ。 */
  flush(): Promise<void> {
    return this.#drawer.flush();
  }

  refreshAssets(): void {
    this.#drawer.refreshAssets();
  }

  /** 凍結した作品か (ADR 0026)。 */
  setFrozen(frozen: boolean): void {
    this.#drawer.setFrozen(frozen);
  }

  /** 設定が変わった (保存前に見せる公開範囲は、設定の既定)。 */
  refresh(): void {
    this.#render();
  }

  /** 開いた作品の応答から来る行 (作者・更新・派生元)。作品が替わるたびに渡される。 */
  setSource(source: SketchAboutSource): void {
    this.#source = source;
    this.#render();
  }

  /** 保存が着地した (更新の行を進める)。 */
  touch(updatedAt: number): void {
    this.#source = { ...this.#source, updatedAt };
    this.#render();
  }

  /** 作品の置き場 (作品ページと Gist)。保存の状態が変わるたびに渡される。 */
  setLinks(links: {
    readonly sketchId: string | null;
    readonly gistUrl: string | null;
  }): void {
    const page =
      links.sketchId === null
        ? null
        : pagePath(sketchPermalink(links.sketchId));
    for (const [selector, href] of [
      ["#sketch-history-link", page === null ? null : `${page}#history`],
      ["#sketch-related-link", page === null ? null : `${page}#related`],
      ["#sketch-gist", links.gistUrl],
    ] as const) {
      const link = this.#find<HTMLAnchorElement>(selector);
      link.hidden = href === null;
      if (href !== null) link.href = href;
      else link.removeAttribute("href");
    }
  }

  /** 「サムネイル」の行を描き直す (#891 / ADR 0135)。 */
  setThumbnail(view: ThumbnailRowView): void {
    const button = this.#thumbnailButton;
    button.disabled = !view.active && view.reason !== null;
    button.setAttribute("aria-pressed", String(view.active));
    button.setAttribute(
      "aria-label",
      view.active
        ? saving.exitCapture
        : view.url === null
          ? saving.capture
          : saving.recapture
    );
    button.toggleAttribute("data-empty", view.url === null);
    if (view.url === null) {
      this.#thumbnailImage.hidden = true;
      this.#thumbnailImage.removeAttribute("src");
    } else {
      if (this.#thumbnailImage.getAttribute("src") !== view.url) {
        this.#thumbnailImage.src = view.url;
      }
      this.#thumbnailImage.hidden = false;
    }
    if (!button.disabled) this.#thumbnailReasonShown = false;
    this.#thumbnailNote.toggleAttribute(
      "data-quiet",
      !view.active && !this.#thumbnailReasonShown
    );
    this.#thumbnailNote.textContent = view.active
      ? saving.captureActiveHint
      : (view.reason ?? saving.captureHint);
    this.#thumbnail.title = this.#thumbnailNote.textContent;
  }

  /** 「作品」のタブの説明欄を開く。作品ページの「編集」から来たとき (`#info`) もここを通る。 */
  openEditor(): void {
    if (!this.#saved) return;
    this.#options.revealWork();
    this.#drawer.open();
  }

  #find<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = this.#panel.querySelector<T>(selector);
    if (element === null) {
      throw new Error(`作品情報のパネルに ${selector} がありません`);
    }
    return element;
  }

  #render(): void {
    const saved = this.#saved;
    this.#find("#sketch-info-unsaved").hidden = saved;
    this.#find("#sketch-info-links").hidden = !saved;

    const { ownerLogin, updatedAt, parent } = this.#source;
    const about: SketchAbout = {
      ownerLogin: ownerLogin ?? "",
      updatedAt: updatedAt ?? 0,
      visibility: this.#options.getDefaultVisibility(),
      aiInvolvement: null,
      parent,
    };
    const facts = sketchFacts(about, pageLocale()).filter(
      ({ key }) =>
        key === "license" ||
        key === "parent" ||
        (key === "visibility" && !saved)
    );
    // 保存した作品の応答が来るまでは更新の時刻が無い。
    if (saved && updatedAt !== null) {
      facts.unshift(sketchByline(about, pageLocale()).updated);
    }
    this.#find("#sketch-info-facts").replaceChildren(
      ...facts.flatMap((fact) => {
        const dt = document.createElement("dt");
        dt.textContent = fact.label;
        const dd = document.createElement("dd");
        dd.dataset.fact = fact.key;
        dd.appendChild(factValue(fact));
        return [dt, dd];
      })
    );
  }
}

/** 行の値。作品ページと同じ姿 (リンクか文字)。 */
function factValue(fact: SketchFact): HTMLElement {
  if (fact.time !== undefined) {
    const time = document.createElement("time");
    time.dateTime = new Date(fact.time).toISOString();
    // 閲覧者のタイムゾーンで描く (エディタは共有キャッシュに載らない)。
    time.textContent = formatDateTime(
      fact.time,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      pageLocale()
    );
    return time;
  }
  const element =
    fact.href === undefined
      ? document.createElement("span")
      : externalLink(fact.text, pagePath(fact.href));
  element.textContent = fact.text;
  if (fact.title !== undefined) element.title = fact.title;
  if (fact.muted === true) element.className = `sketch-${fact.key}-none`;
  if (fact.external === true && element instanceof HTMLAnchorElement) {
    element.rel = "license noopener";
  }
  if (fact.suffix === undefined) return element;
  const group = document.createElement("span");
  group.appendChild(element);
  group.appendChild(document.createTextNode(fact.suffix));
  return group;
}

/** エディタを離れると書きかけから目が離れるので、リンクはどれも別の窓で開く。 */
function externalLink(text: string, href: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.textContent = text;
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}
