/**
 * コレクションのページで 1 本を大きく見る枠 (#918 / #762 の決定「案 B」)。
 *
 * タイルを押すと、ページを移らずに選んだ 1 本を画面いっぱいに重ねる。守ること:
 *
 * - **動かすのはこの 1 本だけ** (タイルは静止画 — ADR 0019)。実行は作品ページと同じ別オリジンの
 *   実行 iframe (`PreviewHost` — 要件 5.1 / ADR 0007) で、作品ごとの実行オリジン (#628) を使う。
 *   隣へ移るたびに前の iframe を捨てる (他人のコードを裏で走らせ続けない)
 * - **作業中ならライブの書き換えに追従する** (ADR 0017・0131)。作品ページと同じ購読
 *   (`LiveClient`) で、版が進んだら中身を取り直してコードと実行を差し替える
 * - **コードの表示は今の閲覧範囲に従う。** コードを伏せたピック (ADR 0055) はコードの欄を出さず、
 *   作品ページへのリンクも出さない (動きだけを見せる)
 * - 作品とコードは作品ページと同じ部品で、重ねる・分ける・コードを隠すを切り替えられる
 *   (#1419 / ADR 1419)。選んだ見え方は、枠を開いている間、隣へ移っても続く
 * - **解説 (README.md) のある作品では、左に解説を足す**。解説にはコードの抜き書きが
 *   入るので、コードを伏せたピックでは解説も出さない
 * - 閉じる・前 / 次・Escape・← / → で操作できる。閉じたら、最後に見ていた作品のタイルへ
 *   フォーカスを戻す
 *
 * 順に替える (#920) はこの上に足した (`collection-rotation.ts`)。外から使うのは `next()` と、
 * 見せる作品が替わるたびに呼ぶ `onShow`・閉じたときの `onClose` だけで、枠はタイマーを持たない。
 */

import {
  assetUrlsForFiles,
  SKETCH_VIEW_ALLOW,
  type SketchFiles,
} from "@p5stage/shared";

import { initialFileName, orderedFileNames } from "../../lib/sketches/content";
import { readmeText } from "../../lib/sketches/readme";
import { sketchViewModeOf, type CodeView } from "../../lib/sketches/view-mode";
import {
  positionLabel,
  stepPosition,
  type FocusItem,
} from "../../lib/studios/collection-focus";
import { collectionPageMessages } from "../../lib/i18n/collection-page";
import { PreviewHost } from "../preview-host";
import { MarkdownView } from "../ui/markdown-view";
import { pageLocale } from "../ui/page-locale";
import { ViewToggle } from "../ui/view-toggle";
import type { ArtInk } from "../ui/art-ink";
import { startSketchCodeInk } from "../sketch/code-ink";
import { LiveClient, type LiveState } from "../sketch/live-client";
import { loadRevisionFiles } from "../sketch/revision-files";
import {
  listenViewKeys,
  rememberArrangement,
  storedArrangement,
} from "../sketch/sketch-view-mode";
import "../../styles/sketch-work.css";
import {
  startCollectionRotation,
  type CollectionRotation,
} from "./collection-rotation";

const t = collectionPageMessages(pageLocale());

/** 作品とコードを左右に並べられる幅 (styles/sketch-work.css と同じ)。 */
const WIDE = "(width >= 48rem)";

/**
 * 開いたときの見え方。コードを読み比べる場所なので、作品ページと違って最初からコードを出し、
 * 並べ方を選んだことが無ければ分ける。狭い幅では欄が小さいので、作品だけから始める。
 */
function initialView(): CodeView {
  return {
    code: window.matchMedia(WIDE).matches,
    split: storedArrangement() !== "overlay",
  };
}

/** 格子の 1 枚。 */
export interface FocusTile {
  /** ページが描いた値。作業中の引き直し (#919) で新しい値に替わる。 */
  item: FocusItem;
  /** 格子の `<li>`。絞り込みのチップが `hidden` を切り替える。 */
  readonly element: HTMLElement;
  /** 押すと大きく見る要素 (カード)。閉じたらここへフォーカスを戻す。 */
  readonly opener: HTMLElement;
}

export interface CollectionFocusOptions {
  readonly dialog: HTMLDialogElement;
  /** 格子のタイル (格子と同じ順)。作業中の引き直し (#919) で増減するので、使うたびに引く。 */
  tiles(): readonly FocusTile[];
  /** アセットの配信オリジン (ADR 0014)。無ければ null。 */
  readonly assetsOrigin: string | null;
  /** 見せる作品が替わった (開いた・隣へ移った)。`position` は今の並びの中の位置。 */
  onShow?(item: FocusItem, position: number, length: number): void;
  /** 閉じた。 */
  onClose?(): void;
}

/**
 * 枠の中の状態。`data-state` として実行面に書く (CSS と E2E が読む)。
 *
 * - `loading` … 中身を取っている・実行環境の描画を待っている
 * - `running` … 作品が画面に出ている
 * - `empty` … 見せられる版がまだ無い
 * - `error` … 中身を取れなかった
 */
export type FocusStageState = "loading" | "running" | "empty" | "error";

/** 1 本を見せている間だけ持つもの。隣へ移る・閉じるときにまとめて捨てる。 */
interface Session {
  readonly tile: FocusTile;
  readonly host: PreviewHost;
  readonly abort: AbortController;
  live: LiveClient | null;
  /** 開いているファイル。追従で組み直しても名前で引き継ぐ。 */
  active: string | null;
}

export class CollectionFocusView {
  readonly #options: CollectionFocusOptions;
  readonly #dialog: HTMLDialogElement;
  readonly #stage: HTMLElement;
  readonly #status: HTMLElement;
  readonly #code: HTMLElement;
  readonly #tabs: HTMLElement;
  readonly #file: HTMLElement;
  readonly #work: HTMLElement;
  readonly #viewHost: HTMLElement;
  readonly #toggle: ViewToggle;
  readonly #ink: ArtInk;
  readonly #readme: HTMLElement;
  readonly #readmeView: MarkdownView;
  #session: Session | null = null;

  constructor(options: CollectionFocusOptions) {
    this.#options = options;
    const dialog = options.dialog;
    this.#dialog = dialog;
    this.#stage = this.#part("[data-focus-stage]");
    this.#status = this.#part("[data-focus-status]");
    this.#code = this.#part("[data-focus-code]");
    this.#tabs = this.#part("[data-focus-tabs]");
    this.#file = this.#part("[data-focus-file]");
    this.#readme = this.#part("[data-focus-readme]");
    this.#readmeView = new MarkdownView(this.#part("[data-focus-readme-body]"));
    this.#work = this.#part("[data-focus-work]");
    this.#viewHost = this.#part("[data-focus-view-mode]");
    const pick = (view: CodeView): void => {
      if (this.#viewHost.hidden) return;
      rememberArrangement(view);
      this.#showView(view);
    };
    this.#toggle = new ViewToggle(this.#viewHost, {
      value: initialView(),
      onChange: pick,
      fullscreen: false,
    });
    listenViewKeys(dialog, () => this.#toggle.value, pick);
    this.#ink = startSketchCodeInk({
      root: this.#work,
      stage: this.#stage,
      code: this.#code,
      blocks: () => [this.#file],
      request: () => this.#session?.host.requestLuma() ?? false,
    });

    this.#part("[data-focus-close]").addEventListener("click", () =>
      this.close()
    );
    this.#part("[data-focus-prev]").addEventListener("click", () =>
      this.prev()
    );
    this.#part("[data-focus-next]").addEventListener("click", () =>
      this.next()
    );
    this.#part("[data-focus-onward]").addEventListener("click", () => {
      this.next();
      // 押したボタンは中身ごと替わるので、続きを読む場所へ移す。
      this.#readme.focus({ preventScroll: true });
    });
    // Escape でもブラウザが閉じる。後始末とフォーカスの戻しは `close` の 1 か所で行う。
    dialog.addEventListener("close", () => this.#closed());
    dialog.addEventListener("keydown", (event) => this.#onKey(event));
  }

  /** 開いているか。 */
  get isOpen(): boolean {
    return this.#dialog.open;
  }

  /** 今見せているタイル (閉じていれば null)。 */
  get current(): FocusTile | null {
    return this.#session?.tile ?? null;
  }

  /**
   * 前 / 次で辿る並び。絞り込みのチップで隠したタイルは飛ばす (見えている格子と同じ順)。
   */
  order(): FocusTile[] {
    return this.#options.tiles().filter((tile) => !tile.element.hidden);
  }

  /** そのタイルを大きく見る (閉じていれば開く)。 */
  open(tile: FocusTile): void {
    const position = this.order().indexOf(tile);
    if (position < 0) return;
    if (!this.#dialog.open) {
      this.#toggle.value = initialView();
      this.#dialog.showModal();
    }
    this.show(position);
    this.#part<HTMLButtonElement>("[data-focus-close]").focus();
  }

  /** 並びの `position` 番目を見せる。閉じていれば何もしない (開くのは `open`)。 */
  show(position: number): void {
    if (!this.#dialog.open) return;
    const order = this.order();
    const tile = order[position];
    if (tile === undefined) return;
    if (this.#session?.tile === tile) return;

    this.#dispose();
    this.#present(tile, position, order);
    this.#options.onShow?.(tile.item, position, order.length);
  }

  /** 次の作品へ (最後なら最初へ回る)。 */
  next(): void {
    this.#step(1);
  }

  /** 前の作品へ (最初なら最後へ回る)。 */
  prev(): void {
    this.#step(-1);
  }

  /** 閉じる。フォーカスは最後に見ていた作品のタイルへ戻す。 */
  close(): void {
    if (this.#dialog.open) this.#dialog.close();
  }

  #step(delta: number): void {
    const current = this.#session?.tile;
    if (current === undefined) return;
    const order = this.order();
    const position = stepPosition(order.length, order.indexOf(current), delta);
    if (position !== null) this.show(position);
  }

  /** 閉じた後 (閉じるボタン・Escape のどちらでも)。 */
  #closed(): void {
    const tile = this.#session?.tile ?? null;
    this.#dispose();
    this.#clear();
    if (tile !== null) {
      tile.opener.focus();
      tile.opener.scrollIntoView({ block: "nearest" });
    }
    this.#options.onClose?.();
  }

  /**
   * ← / → で隣へ。コードの欄の中 (タブ・コードの読み進め) と、順に替える間隔の選択肢の上では
   * 矢印をそちらに渡す (選択肢は矢印で選び直せるブラウザがある)。
   */
  #onKey(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.target instanceof Node && this.#code.contains(event.target)) {
      return;
    }
    if (event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    if (event.key === "ArrowLeft") this.prev();
    else this.next();
  }

  /** タイルの中身を枠に出し、実行と (作業中なら) 追従を始める。 */
  #present(
    tile: FocusTile,
    position: number,
    order: readonly FocusTile[]
  ): void {
    const { item } = tile;
    const { length } = order;
    const dialog = this.#dialog;
    dialog.dataset.sketchId = item.sketchId;
    delete dialog.dataset.revision;
    delete dialog.dataset.liveState;
    if (item.working) dialog.dataset.working = "";
    else delete dialog.dataset.working;
    if (item.codeHidden) dialog.dataset.codeHidden = "";
    else delete dialog.dataset.codeHidden;

    this.#part("[data-focus-title]").textContent = item.title;
    this.#part("[data-focus-author]").textContent = item.author;
    this.#part("[data-focus-working]").hidden = !item.working;
    this.#part("[data-focus-code-hidden-mark]").hidden = !item.codeHidden;
    const link = this.#part<HTMLAnchorElement>("[data-focus-link]");
    if (item.href === null) {
      link.hidden = true;
      link.removeAttribute("href");
    } else {
      link.hidden = false;
      link.href = item.href;
    }
    const edit = this.#part<HTMLAnchorElement>("[data-focus-edit]");
    edit.hidden = item.edit === null;
    if (item.edit === null) edit.removeAttribute("href");
    else edit.href = item.edit;
    this.#part("[data-focus-position]").textContent = positionLabel(
      position,
      length
    );
    for (const selector of ["[data-focus-prev]", "[data-focus-next]"]) {
      this.#part<HTMLButtonElement>(selector).disabled = length < 2;
    }

    // 前の解説は消すが、並べ方は次の中身が届くまで変えない (隣へ移るたびに組み直して見せない)。
    this.#readmeView.render("");
    this.#readme.scrollTop = 0;
    if (item.codeHidden || item.revision === null) this.#layoutReadme(false);
    const onward = this.#part("[data-focus-onward]");
    const following = order[position + 1]?.item;
    onward.hidden = following === undefined;
    onward.textContent =
      following === undefined ? "" : t.onward(following.title);

    // 伏せたコードは欄ごと出さない (DOM にも置かない)。
    this.#code.hidden = item.codeHidden;
    this.#viewHost.hidden = item.codeHidden;
    this.#showView(this.#toggle.value);
    this.#tabs.replaceChildren();
    this.#file.textContent = "";
    this.#setStage(
      item.revision === null && !item.working ? "empty" : "loading"
    );

    const host: PreviewHost = new PreviewHost(this.#stage, {
      previewOrigin: item.runOrigin,
      // カメラ・マイク・MIDI は委譲しない (作品ページと同じ — #627)。使う作品は作品ページで
      // 閲覧者が許してから動かす。
      allow: SKETCH_VIEW_ALLOW,
      onRendered: () => {
        if (this.#session?.host === host) this.#setStage("running");
      },
      onLuma: (luma) => {
        if (this.#session?.host === host) this.#ink.answer(luma);
      },
    });
    const session: Session = {
      tile,
      host,
      abort: new AbortController(),
      live: null,
      active: null,
    };
    this.#session = session;

    if (item.revision !== null) {
      const revision = item.revision;
      void loadRevisionFiles(
        item.sketchId,
        revision,
        session.abort.signal
      ).then((files) => {
        if (this.#session !== session) return;
        // 作業中なら、先に追従が新しい版を出していることがある。古い版で上書きしない。
        if (dialog.dataset.revision !== undefined) return;
        if (files === null) {
          this.#setStage("error");
          this.#layoutReadme(false);
          return;
        }
        this.#apply(session, revision, files);
      });
    }

    if (item.working) {
      session.live = new LiveClient({
        sketchId: item.sketchId,
        revision: item.revision,
        // 取れたときだけ resolve する (LiveClient がその版を覚える)。取れなければ投げて、
        // 次の知らせでもう一度来てもらう。
        applyRevision: async (revision) => {
          const files = await loadRevisionFiles(
            item.sketchId,
            revision,
            session.abort.signal
          );
          if (this.#session !== session) return;
          if (files === null) throw new Error("版の中身を取れません");
          this.#apply(session, revision, files);
        },
        onState: (state) => this.#showLiveState(session, state),
      });
    }
  }

  /** 取れた版を出す。コードを組み直し (伏せていなければ)、実行し直す。 */
  #apply(session: Session, revision: string, files: SketchFiles): void {
    if (this.#dialog.dataset.revision === revision) return;
    this.#dialog.dataset.revision = revision;
    if (!session.tile.item.codeHidden) {
      this.#renderCode(session, files);
      void this.#renderReadme(session, revision, readmeText(files));
    }
    if (this.#stage.dataset.state !== "running") this.#setStage("loading");
    session.host.run(
      files,
      assetUrlsForFiles(files, this.#options.assetsOrigin)
    );
  }

  /**
   * コードを出す。開いているファイルは名前で引き継ぎ、読んでいた位置も残す
   * (作者が別のファイルを直している間に、閲覧者が読んでいた場所を見失わない — 作品ページと同じ)。
   */
  #renderCode(session: Session, files: SketchFiles): void {
    const names = orderedFileNames(files);
    const active =
      session.active !== null && names.includes(session.active)
        ? session.active
        : initialFileName(files);
    const scrollTop = session.active === active ? this.#file.scrollTop : 0;

    const select = (name: string | null): void => {
      session.active = name;
      // `textContent` なので中身は解釈されない (他者のコードを埋めても安全)。
      this.#file.textContent = name === null ? "" : (files[name] ?? "");
      this.#file.dataset.file = name ?? "";
      for (const tab of this.#tabs.querySelectorAll<HTMLButtonElement>(
        "button[data-file]"
      )) {
        tab.setAttribute("aria-selected", String(tab.dataset.file === name));
      }
    };

    this.#tabs.replaceChildren();
    if (names.length > 1) {
      this.#tabs.setAttribute("role", "tablist");
      this.#tabs.setAttribute("aria-label", t.files);
      for (const name of names) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "sketch-tab";
        tab.dataset.file = name;
        tab.textContent = name;
        tab.setAttribute("role", "tab");
        tab.addEventListener("click", () => {
          select(name);
          this.#file.scrollTop = 0;
        });
        this.#tabs.appendChild(tab);
      }
    } else {
      this.#tabs.removeAttribute("role");
      this.#tabs.removeAttribute("aria-label");
    }
    select(active);
    this.#file.scrollTop = scrollTop;
  }

  /** 解説を出す。描画の道具は、解説のある作品を初めて開いたときに読み込む。 */
  async #renderReadme(
    session: Session,
    revision: string,
    text: string | null
  ): Promise<void> {
    if (text === null) {
      this.#layoutReadme(false);
      this.#readmeView.render("");
      return;
    }
    this.#layoutReadme(true);
    const { renderMarkdown } = await import("../../lib/markdown/render");
    // 読み込む間に、隣へ移った・新しい版が届いた。
    if (this.#session !== session || this.#dialog.dataset.revision !== revision)
      return;
    this.#readmeView.render(renderMarkdown(text, { headingBase: 3 }));
  }

  /** 見え方を当てる。コードを伏せたピックでは、選んだ見え方を残したまま作品だけにする。 */
  #showView(view: CodeView): void {
    this.#toggle.value = view;
    this.#work.dataset.view = this.#viewHost.hidden
      ? "work"
      : sketchViewModeOf(view);
  }

  /** 解説の欄を置くか。 */
  #layoutReadme(shown: boolean): void {
    this.#readme.hidden = !shown;
    if (shown) this.#dialog.dataset.readme = "";
    else delete this.#dialog.dataset.readme;
  }

  #showLiveState(session: Session, state: LiveState): void {
    if (this.#session !== session) return;
    this.#dialog.dataset.liveState = state;
    this.#part("[data-focus-follow]").hidden = state !== "live";
  }

  #setStage(state: FocusStageState): void {
    this.#stage.dataset.state = state;
    this.#status.textContent =
      state === "loading"
        ? t.loading
        : state === "empty"
          ? t.notSaved
          : state === "error"
            ? t.cannotOpen
            : "";
  }

  /** 見せている 1 本を捨てる (実行 iframe・購読・取りかけの中身)。 */
  #dispose(): void {
    const session = this.#session;
    if (session === null) return;
    this.#session = null;
    session.abort.abort();
    session.live?.dispose();
    session.host.dispose();
    this.#part("[data-focus-follow]").hidden = true;
  }

  /** 閉じた枠に前の作品の名残を残さない。 */
  #clear(): void {
    const dialog = this.#dialog;
    delete dialog.dataset.sketchId;
    delete dialog.dataset.revision;
    delete dialog.dataset.liveState;
    delete dialog.dataset.working;
    delete dialog.dataset.codeHidden;
    delete this.#stage.dataset.state;
    delete this.#work.dataset.view;
    this.#layoutReadme(false);
    this.#readmeView.render("");
    this.#status.textContent = "";
    this.#tabs.replaceChildren();
    this.#file.textContent = "";
  }

  #part<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = this.#dialog.querySelector<T>(selector);
    if (element === null) {
      throw new Error(`大きく見る枠に ${selector} がありません`);
    }
    return element;
  }
}

/**
 * コレクションのページの格子に、大きく見る枠を付ける。
 *
 * カードのリンクは JS が無ければ今までどおり作品ページへ移る。JS があれば、修飾キー無しの
 * クリックだけを枠で受ける (新しいタブで開く操作はリンクのまま)。リンクの無いカード
 * (コードを伏せたピック) は、押せるボタンとして扱えるようにする。
 *
 * タイルと値は作品 ID (`<li data-tile>`) で結ぶ。値の無いタイルはリンクのまま働く。
 */
export interface CollectionFocus {
  readonly view: CollectionFocusView;
  /** タイルが入れ替わった (#919)。値を新しいものに替え、増えたタイルを押せるようにする。 */
  sync(items: readonly FocusItem[]): void;
}

export function startCollectionFocus(
  dialog: HTMLDialogElement,
  grid: HTMLElement,
  items: readonly FocusItem[],
  assetsOrigin: string | null
): CollectionFocus {
  let tiles: readonly FocusTile[] = [];

  // 順に替える (#920)。枠が作品を替えるたびに数え直し、閉じたら止める。
  let rotation: CollectionRotation | null = null;
  const view = new CollectionFocusView({
    dialog,
    tiles: () => tiles,
    assetsOrigin,
    onShow: (item, _position, length) =>
      rotation?.shown(length, item.playSeconds),
    onClose: () => rotation?.closed(),
  });
  rotation = startCollectionRotation(dialog, view);

  const bind = (tile: FocusTile): void => {
    const { opener } = tile;
    opener.setAttribute("aria-haspopup", "dialog");
    if (!(opener instanceof HTMLAnchorElement)) {
      opener.tabIndex = 0;
      opener.setAttribute("role", "button");
      opener.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        view.open(tile);
      });
    }
    opener.addEventListener("click", (event) => {
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      view.open(tile);
    });
  };

  const sync = (next: readonly FocusItem[]): void => {
    const values = new Map(next.map((item) => [item.sketchId, item]));
    const known = new Map(tiles.map((tile) => [tile.element, tile]));
    tiles = [...grid.querySelectorAll<HTMLElement>(".grid > li")].flatMap(
      (element) => {
        const tile = known.get(element);
        const item = values.get(element.dataset.tile ?? "");
        if (tile !== undefined) {
          // 引き直した値に無い作品 (取り下げられた等) は、読み直すまで前の値のまま見せる。
          if (item !== undefined) tile.item = item;
          return [tile];
        }
        const opener = element.querySelector<HTMLElement>(".card");
        if (item === undefined || opener === null) return [];
        const added: FocusTile = { item, element, opener };
        bind(added);
        return [added];
      }
    );
  };
  sync(items);
  return { view, sync };
}
