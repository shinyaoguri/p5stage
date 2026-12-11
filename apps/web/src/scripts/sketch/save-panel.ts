/**
 * 保存の導線 (Phase 2-3)。
 *
 * **何も尋ねない** (#87 の段階 5)。押せばその場で保存される。エディタは大勢の前へ
 * 投影されながら書かれる場所でもあるので、保存のたびに画面いっぱいの尋ねるダイアログが
 * 出るのは邪魔でしかない。
 *
 * 公開範囲は**設定で 1 度決める** (`settings/definitions.ts` の `defaultVisibility`)。
 * 作った後は作品メニューから変えられる (#165。Gist は常に secret で作り、公開範囲は
 * p5stage 側だけで持つ)。作るたびに聞く理由は無い — 決め方は
 * 「作るたびに選ぶ」ではなく「自分の既定を持つ」で足りる。決めた通りに作られたことは
 * 初回の保存でトーストが言う (edit.astro)。
 *
 * 保存の状態は文字ではなく**保存アイコンそのもの**が持つ (#41 の 6)。移植元は
 * canvastage の `#share-btn.saved` / `.dirty`。
 *
 * **アイコンは GitHub のマーク** (#87 の段階 4)。フロッピーだった頃は「保存した」ことは
 * 分かっても**どこに保存されたのか**がアイコンから読めず、Gist に載っているかどうかは
 * 「GitHub リンクのアイコンが増えたこと」で示していた (増減は気付きにくい)。
 * 保存先そのものをアイコンにすれば、色を見るだけで載っているかどうかが分かる。
 *
 * 置き場は**右上の操作列**。段階 4 では中央 (作品の名前の右) へ移したが、そこは
 * 作品そのものの場所で、保存を混ぜると名前の一部のように読めた。**押すボタンは右上へ
 * 揃える** — どこに保存されるかはアイコンが示すので、置き場所に頼らなくてよい。
 *
 * 読み方は 2 軸。**色 = Gist に載っているか / ドット = 手元に送っていない変更があるか**。
 *
 * - 灰 … まだ Gist に載っていない
 * - 緑 … 載っている
 * - 橙のドット … 未保存の変更がある (色は載っているかどうかのまま)
 * - 明滅 … 送っている最中
 * - 赤 … 保存できなかった。**次の保存まで消えない** (段階 5 でトーストに載せ
 *   なかったのはこのため — 打鍵で消えると、保存できていないまま書き続ける)
 *
 * **下書きの退避もここが言う** (ADR 0099 決定 6)。下書きの印を帯に別に置いていた頃は、
 * 保存の状態と同じことを 2 か所で言っていた。端末へ退避した時刻はボタンの説明
 * (`aria-describedby`) とホバーの文面に入れ、色とドットは保存の状態のまま。下書きが
 * 書けないことは今どおり警告アイコンが示す (scripts/ui/warning-indicator.ts)。
 */

import "../../styles/save-panel.css";

import { formatSavedAt } from "../ui/format-saved-at";
import { makeMenuLink } from "../ui/menu";
import { makeToolbarButton } from "../ui/toolbar-button";

import type { SaveState, SketchMeta } from "./sketch-saver";

/** ボタンの名前。押すと何が起きるかだけを言い、状態は説明が持つ (toolbar-button.ts)。 */
const SAVE_LABEL = "保存";

/** 保存の状態の文面 (読み上げの `status` に流す)。 */
export function describeSaveState(state: SaveState): string {
  switch (state.status) {
    case "unsaved":
      return "未保存";
    case "dirty":
      return "未保存の変更があります";
    case "saving":
      return "保存中…";
    case "saved":
      return state.savedAt === null
        ? "保存済み"
        : `保存しました (${formatSavedAt(state.savedAt)})`;
    case "error":
      return state.message ?? "保存できませんでした";
    case "frozen":
      return "Gist が削除されたため保存できません";
  }
}

/**
 * 下書きの退避の文面。退避していなければ null。
 *
 * 下書きは保存できていない変更だけを表す (保存が通ると消える) ので、出るのは未保存の
 * 変更がある間だけになる。
 */
export function describeDraft(draftSavedAt: number | null): string | null {
  return draftSavedAt === null
    ? null
    : `下書きを端末に退避しました (${formatSavedAt(draftSavedAt)})`;
}

/**
 * 保存のボタンのホバーの文面。名前 (「保存」) の後に、保存の状態と下書きの退避を続ける。
 * 読み上げは名前と説明 (`aria-describedby`) を別に読むので、ここはマウスの人のためのもの。
 */
export function saveButtonTitle(
  state: SaveState,
  draftSavedAt: number | null
): string {
  const draft = describeDraft(draftSavedAt);
  return [SAVE_LABEL, describeSaveState(state), draft]
    .filter((part) => part !== null)
    .join(" — ");
}

export interface SavePanelOptions {
  /**
   * 保存が押された。初回だけ公開範囲が付く (2 回目以降は null)。
   *
   * タイトルはここで尋ねない。名前は画面上部の入力欄が常時持っている (#41 の 3) ので、
   * 保存のたびに聞き直すと同じことを 2 か所で決めることになる。
   */
  onSave(visibility: SketchMeta["visibility"] | null): void;
  /**
   * 初回に作るときの公開範囲 (#87 の段階 5)。
   *
   * 押した時点の設定を引く。設定はドロワーでいつでも変えられるので、作った時の
   * 値を覚え込まない。
   */
  getVisibility(): SketchMeta["visibility"];
}

export class SavePanel {
  readonly #host: HTMLElement;
  readonly #onSave: SavePanelOptions["onSave"];
  readonly #button: HTMLButtonElement;
  readonly #status: HTMLElement;
  readonly #draft: HTMLElement;
  readonly #link: HTMLAnchorElement;
  readonly #getVisibility: SavePanelOptions["getVisibility"];
  #state: SaveState | null = null;
  #draftSavedAt: number | null = null;

  constructor(host: HTMLElement, options: SavePanelOptions) {
    this.#host = host;
    this.#onSave = options.onSave;
    this.#getVisibility = options.getVisibility;
    this.#host.classList.add("save-panel");

    this.#button = makeToolbarButton({
      id: "save",
      icon: "github",
      label: SAVE_LABEL,
      onClick: () => this.save(),
    });
    this.#button.classList.add("save-btn");

    // 状態は保存アイコンの色とドットが持つが、**色もドットも読み上げられない**。
    // 支援技術へは文字で伝える (画面から消すのは見た目の話で、これごと消すと
    // 保存できていないことに気付けなくなる)。
    //
    // ボタンの**名前**ではなく**説明**として渡すのがここの要点。名前に混ぜると
    // 「保存」を押すつもりでホバーするたび状態まで読まされ、`保存 (保存しました
    // (8/14 18:03))` のような入れ子になる。読み上げは「保存 ボタン、未保存の
    // 変更があります」と続けて読む。
    this.#status = document.createElement("span");
    this.#status.className = "save-status-sr";
    this.#status.id = "save-status";
    this.#status.setAttribute("role", "status");
    // 下書きの退避は説明の 2 つ目。**読み上げの `status` には載せない** — 打鍵のたびに
    // 書き直されるので、載せると書いている間ずっと読み上げが割り込む。
    this.#draft = document.createElement("span");
    this.#draft.className = "save-status-sr";
    this.#draft.id = "save-draft";
    this.#button.setAttribute(
      "aria-describedby",
      `${this.#status.id} ${this.#draft.id}`
    );

    // 保存先を確かめる道。正本が自分の GitHub にあることが目に見えるようにする。
    // 行き先は作品メニュー (#87 の段階 3) — 押す頻度は低く、今の作品に属する。
    this.#link = makeMenuLink({
      id: "gist-link",
      icon: "github",
      label: "Gist を開く",
    });
    this.#link.hidden = true;

    // 器に残るのは保存そのものと、その状態を支援技術へ渡す文字だけ。
    // Gist は作品メニューへ移した。作品ページへは帯の「共有」(別の窓で見る・URL を
    // コピー) と出口から行く (ADR 0110 決定 2 / ADR 0099 決定 2)。
    for (const node of [this.#status, this.#draft, this.#button]) {
      this.#host.appendChild(node);
    }
  }

  /**
   * 作品メニューへ差す項目。
   *
   * 出し入れ (`hidden`) は `render()` が今までどおり受け持つ — 押せない操作を
   * 出したままにしない、という線引きは場所が変わっても同じ。
   */
  get menuItems(): HTMLElement[] {
    return [this.#link];
  }

  /** 状態を描き直す。 */
  render(state: SaveState): void {
    this.#state = state;
    // 見た目 (色とドット) は CSS が属性から決める。E2E も意匠ではなくこちらを見る。
    this.#button.dataset.saveStatus = state.status;
    // **Gist に載っているかどうかは status とは別の軸** (#87 の段階 4)。未保存の変更が
    // あっても前の版は載っているし、凍結した作品はもう載っていない (ADR 0026)。
    this.#button.dataset.gist = state.gist === null ? "none" : "present";
    // 名前は「保存」のまま動かさない。状態は `aria-describedby` の先が持つ。
    this.#status.textContent = describeSaveState(state);
    this.#paintDraft();
    // 凍結した作品は押しても何も起きない。押せる形のまま置くと「保存できる」と読める。
    this.#button.disabled =
      state.status === "saving" || state.status === "frozen";

    if (state.gist === null) {
      this.#link.hidden = true;
      return;
    }
    this.#link.hidden = false;
    this.#link.href = state.gist.url;
  }

  /**
   * 下書きを端末に退避した時刻 (ADR 0099 決定 6)。`null` で「退避していない」(保存が通って
   * 下書きが消えた・まだ書いていない)。
   */
  setDraftSavedAt(savedAt: number | null): void {
    this.#draftSavedAt = savedAt;
    this.#paintDraft();
  }

  #paintDraft(): void {
    const savedAt = this.#draftSavedAt;
    this.#draft.textContent = describeDraft(savedAt) ?? "";
    // 時刻そのものは文面を経由せずに読めるようにしておく (E2E はこちらを見る)。
    if (savedAt === null) delete this.#button.dataset.draftSavedAt;
    else this.#button.dataset.draftSavedAt = String(savedAt);
    // ホバーの文面。状態がまだ無い (描く前) うちは名前だけ。
    this.#button.title =
      this.#state === null ? SAVE_LABEL : saveButtonTitle(this.#state, savedAt);
  }

  /**
   * 押されたら保存する。**尋ねない** (#87 の段階 5)。
   *
   * 初回だけは器を作る値 (名前と公開範囲) が要る。名前は画面上部の入力欄が、
   * 公開範囲は設定が、それぞれ押す前から持っているので、ここで聞き直すものは何も
   * 残らない。
   */
  /** 保存する。ボタンを押したときと、保存前の「共有」の案内から (#711)。 */
  save(): void {
    // 2 回目からは公開範囲も要らない (変えるのは「共有」の役 — #711)。
    if (this.#state !== null && this.#state.sketchId !== null) {
      this.#onSave(null);
      return;
    }
    this.#onSave(this.#getVisibility());
  }
}
