/**
 * 帯の「共有」(#711 / ADR 0110 決定 2)。エディタと作品ページで同じ部品。
 *
 * 誰に見せるか (公開範囲)・どう渡すか (URL・別の窓・スタジオ)・いま見せるか (ライブ) を
 * 1 つの入口にまとめる。以前は公開範囲を変える入口が「作品について」のドロワーの中にあり、
 * 見せる操作から見つけられなかった。
 *
 * | 項目 | エディタ | 作品ページ |
 * |---|---|---|
 * | 公開範囲の切り替え | 保存した作品 | 作者だけ |
 * | URL をコピー | 保存した作品 | 全員 |
 * | ライブ・リアクション | 保存した作品 | 無い |
 * | ページが足す項目 (`addItem`) | スタジオへ出す | 派生を作る (作者だけ) |
 *
 * - **顔**: ライブにかかわる状態 (ライブ中・接続中・断られた) の間はライブの印
 *   (`broadcast-indicator.ts` — 印と人数)、それ以外は共有のアイコン。限定公開の作品には
 *   鍵を添える (変えられる人にだけ。ほかの人には帯の札が言う)。エディタでは操作が右のパネルの
 *   「作品」のタブに並んでいるので、顔はライブにかかわる間だけパネルの下端に出る (#1275)
 * - **エディタの説明の行**は、読ませる必要があるとき (ライブ中・一覧に載らない・押せない項目を
 *   押した) だけ見せる。それ以外は乗せたときと読み上げで読める
 * - **保存前の作品**では、スタジオへ出すだけを見せる (ダイアログが保存まで受け持つ — ADR 0059)
 * - **作品ページの HTML は共有キャッシュに載る** (ADR 0011) ので、作者かどうかで
 *   書き分けない。作者向けの項目は、作者だと分かってから `update` で出す
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import "../../styles/share-menu.css";

import { EDIT_SEAL_IDLE_MINUTES } from "../../lib/live/presence";
import { viewerCountView } from "../../lib/live/viewers";
import {
  moderationHoldNote,
  type ModerationHold,
} from "../../lib/moderation/report";
import { sketchPermalink } from "../../lib/sketches/content";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import type { Visibility } from "../../lib/sketches/sketch";
import {
  listingHoldNote,
  visibilityDescription,
  visibilityLabel,
} from "../../lib/sketches/sketch-about";
import {
  DropdownMenu,
  makeMenuHeading,
  makeMenuItem,
  setMenuItemLabel,
} from "../ui/menu";
import { pageLocale } from "../ui/page-locale";
import { SegmentedSwitch } from "../ui/segmented-switch";
import type { Inspector } from "../editor/inspector";
import {
  ICONS,
  makeToolbarButton,
  setToolbarButtonLabel,
} from "../ui/toolbar-button";

import {
  canStartLive,
  liveScopeOf,
  type AuthorPresenceState,
} from "./author-presence";

const locale = pageLocale();
const t = sketchMessages(locale);

/** 「共有」が知る作品の状態。 */
export interface ShareState {
  /** 器 (作品) の id。null なら保存前。 */
  readonly sketchId: string | null;
  /** 公開範囲を変えられる人か。エディタでは常に true、作品ページでは作者だと分かってから。 */
  readonly manages: boolean;
  readonly visibility: Visibility;
  /** 一覧に載せない理由 (#551)。作者への応答にしか来ない。 */
  readonly listingHold: ListingHold | null;
  /** 運営の処分 (#451)。作者への応答にしか来ない。 */
  readonly moderationHold: ModerationHold | null;
  /**
   * ライブの状態 (`liveView` — 作者の接続の状態とライブの選択から決めたもの)。
   * ライブを選んでいなければ "off"。
   */
  readonly presence: AuthorPresenceState;
  /** 作者が「ライブを始める」を選んでいるか (#691)。 */
  readonly live: boolean;
  /** 今この作品を見ている数 (`onViewers`)。 */
  readonly viewers: number | null;
  /** Gist が消えて凍結した作品か (ADR 0026)。 */
  readonly frozen: boolean;
  /** 中身が Gist に載っているか。載るまではライブにならない。 */
  readonly saved: boolean;
  /**
   * スタジオに結び付いた作品か (#858 / ADR 0131)。限定公開でも、結び付いていれば
   * スタジオの所属者にだけ見せるライブを始められる。作品ページでは使わない (false のまま)。
   */
  readonly studioTied: boolean;
  /**
   * 「作業中を見せ合う」コレクションで結び付いた作品か (#859 / ADR 0131 決定 7)。真なら
   * エディタで開いている間は選ばなくても所属者に見え、「この回はスタジオに見せない」を出す。
   */
  readonly studioShared: boolean;
  /** このタブで「この回はスタジオに見せない」を選んでいるか (#859)。 */
  readonly studioShareOff: boolean;
  /** サーバが「コレクションの設定で所属者に見せている」と答えたか (#859)。 */
  readonly studioAuto: boolean;
  /**
   * 公開の段階が、外へのライブ・スタジオの所属者に見せることを許しているか (#1182)。偽なら
   * 始める操作を押せなくし、理由を言う。
   */
  readonly liveReleased: boolean;
  readonly studioReleased: boolean;
  /** ライブを出していない環境か (#1168)。始める操作ごと出さない。 */
  readonly liveHidden: boolean;
}

const INITIAL_STATE: ShareState = {
  sketchId: null,
  manages: false,
  visibility: "unlisted",
  listingHold: null,
  moderationHold: null,
  presence: "off",
  live: false,
  viewers: null,
  frozen: false,
  saved: false,
  studioTied: false,
  studioShared: false,
  studioShareOff: false,
  studioAuto: false,
  liveReleased: true,
  studioReleased: true,
  liveHidden: false,
};

/** 今の公開範囲で始めるライブを、公開の段階が許しているか (#1182)。 */
export function isLiveReleased(
  state: Pick<ShareState, "visibility" | "liveReleased" | "studioReleased">
): boolean {
  return liveScopeOf(state) === "public"
    ? state.liveReleased
    : state.studioReleased;
}

/**
 * ライブの状態の 1 行。
 *
 * ライブ中なら何人が見ているか、ライブでなければ始めると何が起きるか、始められなければ
 * **なぜ始められないか**を言う。
 */
export function liveStatusLine(state: ShareState): string {
  switch (state.presence) {
    case "connected": {
      const viewers =
        viewerCountView(state.viewers, "author", locale)?.label ?? t.noViewers;
      // 選んでいないが、コレクションの「作業中を見せ合う」で所属者に見えている回 (#859)。
      if (!state.live && state.studioAuto) return t.liveStudioAuto(viewers);
      // 限定公開のライブはスタジオの所属者にだけ見える (#858 / ADR 0131)。一覧には載らない。
      return state.visibility === "unlisted"
        ? t.liveStudio(viewers)
        : t.livePublic(viewers);
    }
    case "connecting":
      return t.liveConnecting;
    case "refused":
      return t.liveRefused;
    case "off":
      break;
  }
  if (state.frozen) {
    return t.liveFrozen;
  }
  if (state.visibility === "unlisted" && !state.studioTied) {
    return t.liveUnlisted;
  }
  if (!state.saved) {
    return t.liveUnsaved;
  }
  if (!isLiveReleased(state)) {
    return state.liveReleased ? t.liveStudioClosed : t.liveClosed;
  }
  // ライブでない間の保存は、編集の回の区切りまで作者以外に見えない (#679 / ADR 0108)。
  // 保存した途端に見えると思わせないよう、いつ見えるかと、ライブとの違いを言う。
  if (state.visibility === "unlisted") {
    return t.liveOffStudio(EDIT_SEAL_IDLE_MINUTES);
  }
  return t.liveOffPublic(EDIT_SEAL_IDLE_MINUTES);
}

/** 「この回はスタジオに見せない」の項目の見え方 (#859)。 */
export interface StudioShareItemView {
  /** 出さないか (見せ合うコレクションに結び付いていない・未保存・凍結・公開の段階が許さない)。 */
  readonly hidden: boolean;
  readonly label: string;
  /** 項目の下に添える 1 行。 */
  readonly note: string;
}

/**
 * 「この回はスタジオに見せない」の項目の見え方 (#859 / ADR 0131 決定 10)。
 *
 * 出すのは「作業中を見せ合う」コレクションに結び付いた、保存済みで凍結していない作品だけ。
 * 止めるのはタブを閉じるまで (次に開けばまた見える) なので、それを言う。
 */
export function studioShareItemView(state: ShareState): StudioShareItemView {
  if (
    !state.studioShared ||
    !state.saved ||
    state.frozen ||
    !state.studioReleased
  ) {
    return { hidden: true, label: t.studioStop, note: "" };
  }
  if (state.studioShareOff) {
    return {
      hidden: false,
      label: t.studioResume,
      note: t.studioResumeNote,
    };
  }
  return {
    hidden: false,
    label: t.studioStop,
    note: t.studioStopNote,
  };
}

/** ライブを始める・終える項目の見え方 (#691)。 */
export interface LiveItemView {
  readonly label: string;
  /** 押せないか (限定公開・凍結・未保存・公開の段階が許さない、で、ライブを選んでもいないとき)。 */
  readonly disabled: boolean;
}

/**
 * ライブを始める・終える項目の見え方。**選んでいる間は「終える」を必ず押せる** —
 * 選んだ後に限定公開へ変えた場合なども、選択を取り消す道を残す。
 */
export function liveItemView(state: ShareState): LiveItemView {
  if (state.live) return { label: t.endLive, disabled: false };
  return {
    label: t.startLive,
    disabled: !canStartLive(state) || !isLiveReleased(state),
  };
}

/**
 * 公開範囲の下に添える 1 行。今の公開範囲で誰に見えるかを言う。
 *
 * 運営の処分は公開範囲によらず先に言う。公開なのに一覧に載らない作品では、その理由を言う
 * (「並びます」と言って並ばないと、なぜ出ないのかが分からない — #551)。
 */
export function visibilityNote(state: ShareState): string {
  if (state.moderationHold !== null) return moderationHoldNote(locale);
  if (state.visibility === "public" && state.listingHold !== null) {
    return listingHoldNote(state.listingHold, locale);
  }
  return visibilityDescription(state.visibility, locale);
}

/**
 * 開閉ボタンの名前。鍵とライブの印は読み上げられないので、今の状態を名前にも入れる。
 * 変えられない人には状態を言わない (帯の札が言う)。
 */
export function shareLabel(state: ShareState, open: boolean): string {
  if (open) return t.shareClose;
  if (state.sketchId === null) return t.shareUnsaved;
  if (!state.manages) return t.share;
  return state.presence === "connected"
    ? t.shareLive
    : t.shareAs(visibilityLabel(state.visibility, locale));
}

export interface ShareMenuOptions {
  /** 公開範囲の反対側が選ばれた。確認から送信までは使う側が持つ。 */
  onVisibilityChange(next: Visibility): void;
  /** コピーできた・できなかったを知らせる (トースト)。 */
  onCopied(url: string): void;
  onCopyFailed(url: string): void;
  /** エディタだけの操作。作品ページでは渡さない。 */
  readonly editor?: {
    readonly inspector: Inspector;
    /** 公開範囲の切り替えの置き場。 */
    readonly visibilityHost: HTMLElement;
    /** 作者がライブを始める (true)・終える (false) を選んだ (#691)。 */
    onLiveChange(live: boolean): void;
    /** 作者が「この回はスタジオに見せない」(true)・戻す (false) を選んだ (#859)。 */
    onStudioShareChange?(off: boolean): void;
  };
}

export class ShareMenu {
  readonly #host: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #menu: DropdownMenu | null;
  readonly #body: HTMLElement;
  readonly #options: ShareMenuOptions;
  readonly #visibility: SegmentedSwitch<Visibility>;
  readonly #visibilityNote: HTMLElement;
  /** 器ができてから出す行。公開範囲は `manages` でも出し分ける。 */
  readonly #afterSave: readonly HTMLElement[];
  readonly #copyItem: HTMLButtonElement;
  readonly #liveItem: HTMLButtonElement | null = null;
  readonly #liveStatus: HTMLElement | null = null;
  readonly #studioShareItem: HTMLButtonElement | null = null;
  readonly #studioShareNote: HTMLElement | null = null;
  #state: ShareState;
  /** ライブを始められない理由を見せているか (押せない項目を押した後)。 */
  #liveReasonShown = false;

  constructor(
    host: HTMLElement,
    options: ShareMenuOptions,
    initial: Partial<ShareState> = {}
  ) {
    this.#host = host;
    this.#options = options;
    this.#state = { ...INITIAL_STATE, ...initial };
    this.#host.classList.add("share-menu");

    this.#toggle = makeToolbarButton({
      id: "share-toggle",
      icon: "share",
      label: shareLabel(this.#state, false),
      ...(options.editor ? {} : { text: t.share }),
    });
    this.#toggle.classList.add("share-toggle");
    const lock = document.createElement("span");
    lock.className = "share-lock";
    lock.setAttribute("aria-hidden", "true");
    lock.innerHTML = ICONS.lock;
    this.#toggle.appendChild(lock);

    if (options.editor) {
      this.#menu = null;
      this.#host.appendChild(this.#toggle);
      const inspector = options.editor.inspector;
      this.#toggle.addEventListener("click", () => inspector.reveal("share"));
      this.#body = inspector
        .section("share")
        .querySelector<HTMLElement>(".menu-body")!;
    } else {
      this.#menu = new DropdownMenu(this.#host, this.#toggle, {
        id: "share-menu",
        label: t.share,
        labelFor: (open) => shareLabel(this.#state, open),
      });
      this.#body = this.#menu.body;
    }
    // `append(...)` は Workers の型 (HTMLRewriter) とぶつかるので 1 つずつ足す。
    const body = this.#body;
    const add = (rows: readonly HTMLElement[]): void => {
      for (const row of rows) body.appendChild(row);
    };
    if (this.#menu) body.appendChild(makeMenuHeading(t.share));

    const note = (id: string): HTMLElement => {
      const line = document.createElement("p");
      line.className = "menu-note share-note";
      line.id = id;
      return line;
    };

    const afterSave: HTMLElement[] = [];
    const editor = options.editor;
    const choice = document.createElement("div");
    choice.className = "share-visibility";
    this.#visibility = new SegmentedSwitch<Visibility>(choice, {
      label: t.visibility,
      value: this.#state.visibility,
      options: (["unlisted", "public"] as const).map((value) => ({
        value,
        text: visibilityLabel(value, locale),
        label: visibilityDescription(value, locale),
        id: `share-visibility-${value}`,
      })),
      onSelect: (next) => {
        // 確認のダイアログに重ならないよう、先に閉じる。フォーカスは開閉ボタンへ返す —
        // ダイアログは閉じたときに、開く前の要素へフォーカスを戻す。
        this.#menu?.closeAndFocus();
        this.#options.onVisibilityChange(next);
      },
    });
    this.#visibilityNote = note("share-visibility-note");
    if (editor === undefined) add([choice, this.#visibilityNote]);
    else {
      editor.visibilityHost.appendChild(choice);
      add([this.#visibilityNote]);
    }

    this.#copyItem = makeMenuItem({
      id: "share-copy-url",
      icon: "link",
      label: t.copyUrl,
      onClick: () => void this.#copy(),
    });
    afterSave.push(this.#copyItem);
    body.appendChild(this.#copyItem);

    if (editor !== undefined) {
      // ライブを始める・終える (#691 / ADR 0108)。押すとメニューは閉じる (menu.ts) — 結果は
      // 顔の印 (ライブの印と人数) に出る。
      this.#liveItem = makeMenuItem({
        id: "share-live",
        icon: "broadcast",
        label: t.startLive,
        onClick: () => {
          if (liveItemView(this.#state).disabled) {
            // 押せない理由は、押そうとしたときに見せる。
            this.#liveReasonShown = true;
            this.#paint();
            return;
          }
          editor.onLiveChange(!this.#state.live);
        },
      });
      this.#liveStatus = note("share-live-status");
      this.#toggle.setAttribute("aria-describedby", this.#liveStatus.id);
      // この回はスタジオに見せない (#859)。見せ合うコレクションに結び付いた作品でだけ出す。
      this.#studioShareItem = makeMenuItem({
        id: "share-studio-share",
        icon: "studio",
        label: t.studioStop,
        onClick: () => {
          if (studioShareItemView(this.#state).hidden) return;
          editor.onStudioShareChange?.(!this.#state.studioShareOff);
        },
      });
      this.#studioShareNote = note("share-studio-share-note");
      this.#studioShareNote.toggleAttribute("data-quiet", true);
      this.#liveItem.setAttribute("aria-describedby", this.#liveStatus.id);
      this.#studioShareItem.setAttribute(
        "aria-describedby",
        this.#studioShareNote.id
      );
      const rows = [
        this.#liveItem,
        this.#liveStatus,
        this.#studioShareItem,
        this.#studioShareNote,
      ];
      afterSave.push(...rows);
      add(rows);
      // URL とライブの間には、後からスタジオへの提出などが入る。
      const actions = document.createElement("div");
      actions.className = "share-actions";
      body.insertBefore(actions, this.#copyItem);
      actions.replaceChildren(this.#copyItem, this.#liveItem);
    }
    this.#afterSave = afterSave;

    this.#paint();
  }

  /** 顔に添える印 (ライブの印) の置き場。開閉ボタンそのもの。 */
  get face(): HTMLButtonElement {
    return this.#toggle;
  }

  /** 渡し方の項目を足す (スタジオへ出す・派生を作る)。ライブの群の前に並ぶ。 */
  addItem(item: HTMLElement): void {
    this.#copyItem.parentElement!.insertBefore(
      item,
      this.#copyItem.nextSibling
    );
  }

  /** ライブの群の末尾に項目を足す (リアクションの受け付け)。 */
  addLiveItem(item: HTMLElement): void {
    this.#body.appendChild(item);
  }

  /** 状態の一部を差し替えて描き直す。 */
  update(next: Partial<ShareState>): void {
    this.#state = { ...this.#state, ...next };
    this.#paint();
  }

  async #copy(): Promise<void> {
    const id = this.#state.sketchId;
    if (id === null) return;
    const url = new URL(sketchPermalink(id), window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      this.#options.onCopied(url);
    } catch {
      this.#options.onCopyFailed(url);
    }
  }

  #paint(): void {
    const state = this.#state;
    const unsaved = state.sketchId === null;
    for (const row of this.#afterSave) row.hidden = unsaved;

    const managed = !unsaved && state.manages;
    this.#visibility.element.hidden = !managed;
    this.#visibilityNote.hidden = !managed;
    this.#visibility.value = state.visibility;
    this.#visibilityNote.textContent = visibilityNote(state);
    if (this.#options.editor !== undefined) {
      this.#visibilityNote.toggleAttribute(
        "data-quiet",
        state.moderationHold === null &&
          (state.visibility !== "public" || state.listingHold === null)
      );
    }

    if (this.#liveStatus !== null) {
      this.#liveStatus.textContent = unsaved ? "" : liveStatusLine(state);
      if (state.presence !== "off" || !liveItemView(state).disabled) {
        this.#liveReasonShown = false;
      }
      this.#liveStatus.toggleAttribute(
        "data-quiet",
        state.presence === "off" && !this.#liveReasonShown
      );
    }
    if (state.liveHidden) {
      if (this.#liveItem !== null) this.#liveItem.hidden = true;
      if (this.#liveStatus !== null) this.#liveStatus.hidden = true;
    }
    if (this.#liveItem !== null) {
      const live = liveItemView(state);
      setMenuItemLabel(this.#liveItem, live.label);
      // `disabled` にはしない (`reactions-toggle.ts` と同じ — フォーカスが外れてメニューが
      // 閉じる)。押せないことは `aria-disabled` で伝え、押されたら `onClick` が断る。
      this.#liveItem.setAttribute("aria-disabled", String(live.disabled));
      this.#liveItem.title = this.#liveStatus?.textContent ?? "";
    }

    if (this.#studioShareItem !== null && this.#studioShareNote !== null) {
      const share = studioShareItemView(state);
      setMenuItemLabel(this.#studioShareItem, share.label);
      this.#studioShareItem.hidden = unsaved || share.hidden;
      this.#studioShareNote.hidden = unsaved || share.hidden;
      this.#studioShareNote.textContent = share.note;
      this.#studioShareItem.title = share.note;
    }

    // 顔は CSS がこの属性から決める (ライブの印・鍵・保存前の薄さ)。
    this.#host.dataset.presence = state.presence;
    if (managed) this.#host.dataset.visibility = state.visibility;
    else delete this.#host.dataset.visibility;
    if (this.#menu) this.#menu.renderLabel();
    else {
      setToolbarButtonLabel(this.#toggle, shareLabel(state, false));
    }
  }
}
