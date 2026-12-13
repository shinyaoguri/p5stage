/**
 * エディタの「情報」(#712 / ADR 0110 決定 3)。作品ページと同じ器
 * (`components/SketchInfoPanel.astro`) を空で描いておき、開いた作品の値をここから埋める。
 *
 * 行の並び・見出し・表記は作品ページと同じ `lib/sketches/sketch-about.ts` から引く。ここは
 * 見せるだけで、直すのはインスペクタの作品情報 (`sketch-edit-drawer.ts`)、公開範囲は帯の「共有」。
 *
 * 保存前の作品では、ボタンを薄く出し、開くと先に保存するよう案内する (「共有」と同じ)。
 * ライセンスと公開範囲の行はそのときも出す — 保存すると何になるかを、保存する前に読める。
 */

import "../../styles/sketch-info-panel.css";

import { sketchPermalink, tagPath } from "../../lib/sketches/content";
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
import { InfoPopover } from "./info-popover";
import { SketchEditDrawer } from "./sketch-edit-drawer";
import {
  EMPTY_SKETCH_INFO,
  type SketchInfo,
  type SketchInfoPanelOptions,
} from "./sketch-info";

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
  /** 保存前の案内から作品を保存する。 */
  onSaveSketch(): void;
  /** 保存前の下書きを捨てて新しく書き始める (確認から移動までページ側が持つ)。 */
  onDiscardDraft(): void;
  /** 作品を消す (確認から送信までページ側が持つ)。 */
  onDelete(): void;
}

export interface InfoPanelElements {
  readonly toggle: HTMLElement;
  readonly panel: HTMLElement;
  readonly drawer: HTMLElement;
}

export class EditorInfoPanel {
  readonly #options: EditorInfoPanelOptions;
  readonly #toggle: HTMLElement;
  readonly #panel: HTMLElement;
  readonly #popover: InfoPopover;
  readonly #drawer: SketchEditDrawer;
  readonly #edit: HTMLButtonElement;

  #info: SketchInfo = EMPTY_SKETCH_INFO;
  #source: SketchAboutSource = {
    ownerLogin: null,
    updatedAt: null,
    parent: null,
  };
  #visibility: Visibility | null = null;
  #saved = false;

  constructor(elements: InfoPanelElements, options: EditorInfoPanelOptions) {
    this.#options = options;
    this.#toggle = elements.toggle;
    this.#panel = elements.panel;
    this.#popover = new InfoPopover(elements.panel, elements.toggle);
    this.#drawer = new SketchEditDrawer(elements.drawer, {
      onSave: (info, previous) => options.onSave(info, previous),
      getAssetCount: () => options.getAssetCount(),
      onSaved: (info) => this.setInfo(info),
    });

    this.#edit = document.createElement("button");
    this.#edit.type = "button";
    this.#edit.className = "button button-dense";
    this.#edit.id = "sketch-info-edit";
    this.#edit.textContent = "編集";
    this.#edit.addEventListener("click", () => this.openEditor());
    this.#find("#sketch-info-edit-host").appendChild(this.#edit);

    this.#find("#sketch-info-save").addEventListener("click", () => {
      this.#popover.close();
      options.onSaveSketch();
    });
    this.#find("#sketch-info-discard").addEventListener("click", () => {
      this.#popover.close();
      options.onDiscardDraft();
    });

    const remove = makeMenuItem({
      id: "sketch-delete-button",
      icon: "trash",
      label: "この作品を削除",
      onClick: () => {
        this.#popover.close();
        options.onDelete();
      },
    });
    this.#find("#sketch-danger").appendChild(remove);

    // 項目を押したら閉じる (別の窓で開くリンクの後に、パネルだけが残らない)。
    this.#find("#sketch-info-links").addEventListener("click", () =>
      this.#popover.close()
    );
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
    this.#info = { ...info, tags: [...info.tags] };
    this.#drawer.setInfo(this.#info);
    this.#render();
  }

  refreshAssets(): void {
    this.#drawer.refreshAssets();
  }

  /** 凍結した作品か (ADR 0026)。 */
  setFrozen(frozen: boolean): void {
    this.#drawer.setFrozen(frozen);
  }

  /** 作品の名前 (インスペクタの入力欄の値)。 */
  setTitle(title: string): void {
    this.#find("#sketch-info-title").textContent = title;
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

  /** 今の公開範囲。 */
  setVisibility(visibility: Visibility): void {
    this.#visibility = visibility;
    this.#render();
  }

  /** 作品の置き場 (作品ページと Gist)。保存の状態が変わるたびに渡される。 */
  setLinks(links: {
    readonly sketchId: string | null;
    readonly gistUrl: string | null;
  }): void {
    const page =
      links.sketchId === null ? null : sketchPermalink(links.sketchId);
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

  /** インスペクタの説明欄を開く。作品ページの「編集」から来たとき (`#info`) もここを通る。 */
  openEditor(): void {
    if (!this.#saved) return;
    this.#popover.close();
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
    this.#toggle.toggleAttribute("data-unsaved", !saved);
    this.#find("#sketch-info-unsaved").hidden = saved;
    this.#edit.hidden = !saved;
    this.#find("#sketch-info-title").hidden = !saved;
    this.#find("#sketch-info-links").hidden = !saved;
    this.#find("#sketch-danger").hidden = !saved;

    const description = this.#find("#sketch-info-description");
    description.textContent = this.#info.description;
    description.hidden = !saved || this.#info.description === "";

    const tags = this.#find("#sketch-info-tags");
    tags.hidden = !saved || this.#info.tags.length === 0;
    tags.replaceChildren(
      ...this.#info.tags.map((tag) => {
        const item = document.createElement("li");
        const link = externalLink(tag, tagPath(tag));
        link.className = "chip";
        item.appendChild(link);
        return item;
      })
    );

    const about: SketchAbout = {
      ownerLogin: this.#source.ownerLogin ?? "",
      updatedAt: this.#source.updatedAt ?? 0,
      visibility:
        (saved ? this.#visibility : null) ??
        this.#options.getDefaultVisibility(),
      aiInvolvement: this.#info.aiInvolvement,
      parent: this.#source.parent,
    };
    this.#renderByline(about);
    this.#find("#sketch-info-facts").replaceChildren(
      ...sketchFacts(about).flatMap((fact) => {
        const dt = document.createElement("dt");
        dt.textContent = fact.label;
        const dd = document.createElement("dd");
        dd.dataset.fact = fact.key;
        dd.appendChild(factValue(fact));
        return [dt, dd];
      })
    );
  }

  /**
   * 題の下の「作者 · 更新」。作品ページと同じ `sketchByline` から引く。保存した作品の応答が
   * 来るまでは作者も更新も無いので、両方そろうまで隠す。
   */
  #renderByline(about: SketchAbout): void {
    const byline = this.#find("#sketch-info-byline");
    const { ownerLogin, updatedAt } = this.#source;
    byline.hidden = !this.#saved || ownerLogin === null || updatedAt === null;
    if (byline.hidden) {
      byline.replaceChildren();
      return;
    }
    const { owner, updated } = sketchByline(about);
    const separator = document.createElement("span");
    separator.ariaHidden = "true";
    separator.textContent = "·";
    const when = document.createElement("span");
    when.className = "sketch-updated";
    const time = document.createElement("time");
    if (updated.time !== undefined) {
      time.dateTime = new Date(updated.time).toISOString();
      // 閲覧者のタイムゾーンで描く (エディタは共有キャッシュに載らない)。
      time.textContent = formatDateTime(
        updated.time,
        Intl.DateTimeFormat().resolvedOptions().timeZone
      );
    }
    when.appendChild(time);
    when.appendChild(document.createTextNode(` ${updated.label}`));
    byline.replaceChildren(factValue(owner), separator, when);
  }
}

/** 行の値。作品ページと同じ姿 (リンクか文字)。 */
function factValue(fact: SketchFact): HTMLElement {
  const element =
    fact.href === undefined
      ? document.createElement("span")
      : externalLink(fact.text, fact.href);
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
