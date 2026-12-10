/**
 * 作品のアセットを扱うパネル。画面右端から出入りするドロワー (Phase 3-4)。
 *
 * 出入りと `inert` の作法は設定パネル (#41 の 4) と同じ。**開いている間だけ場所を
 * 取り、閉じればアイコンだけになる**パネルで、コードを見ながらアセットの名前を
 * 確かめられるようにする (モーダルにすると確かめたい相手が隠れる)。
 *
 * 映すのは `assets.json` そのもので、パネルはコピーを持たない — 開くたびに今の
 * ファイル構成から読み直す。手で編集する道は 3-2 が意図して残してあり、コピーを
 * 正にすると手で直した内容を次の操作で踏み潰す (詳細は assets/manifest-edit.ts)。
 *
 * 落とす先は**画面のどこでもよい**。ドロワーの中だけで受けると、閉じているときに
 * 落としたファイルをブラウザがそのまま開いてしまい (既定の動作)、書きかけの
 * スケッチごと画面が飛ぶ。窓で受けて、開いてから取り込む。
 */

import { ASSET_TYPES, assetUrl, type SketchFiles } from "@p5stage/shared";

import { formatBytes } from "../../lib/assets/asset";
import "../../styles/assets-panel.css";
import { askConfirm } from "../ui/confirm-dialog";
import type { ToastType } from "../ui/toast";
import { focusMenuOpener, makeMenuItem, setMenuItemLabel } from "../ui/menu";
import {
  fetchAssetLibrary,
  libraryRows,
  releaseAsset,
  type AssetBlob,
  type AssetLibrary,
  type AssetUsage,
  type LibraryRow,
} from "./asset-library";
import { uploadAsset } from "./asset-upload";
import {
  addAsset,
  readManifestState,
  removeAsset,
  type ManifestAsset,
} from "./manifest-edit";
import { exclusiveDrawer } from "../ui/drawer-exclusive";

export interface AssetsPanelOptions {
  /** アセットの配信オリジン (ADR 0014)。無い構成では見本を出さない。 */
  readonly assetsOrigin: string | null;
  /** いまのファイル構成。開くたび・書き換えるたびに読み直す。 */
  getFiles(): SketchFiles;
  /** `assets.json` を書き換えた。エディタへ書き戻す。 */
  onWrite(content: string): void;
  /** 出来事の報告 (トーストの受け口)。 */
  onNotice(message: string, type: ToastType): void;
}

/** ファイル選択に出す拡張子。allowlist (要件 3.3) と同じ並びから作る。 */
const ACCEPT = Object.values(ASSET_TYPES).flat().join(",");

/** 見本 (サムネイル) を出せる形式。 */
function isPreviewable(mime: string): boolean {
  return mime.startsWith("image/");
}

/** 見本を出せない形式に添える短い名前 (`model/gltf-binary` → `GLTF`)。 */
function typeBadge(mime: string): string {
  const subtype = mime.split("/")[1] ?? mime;
  return (subtype.split(/[+-]/)[0] ?? subtype).toUpperCase();
}

/**
 * 持ち込んだ日。名前を持たないアセットを見分ける手掛かりの 1 つ (3-4b)。
 *
 * 画面の文言は日本語で固定なので、日付も端末のロケールに委ねず揃える。
 */
function formatDate(createdAt: number): string {
  return new Date(createdAt).toLocaleDateString("ja-JP");
}

export class AssetsPanel {
  readonly #container: HTMLElement;
  readonly #options: AssetsPanelOptions;
  readonly #body: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #content: HTMLElement;
  readonly #footer: HTMLElement;
  readonly #picker: HTMLInputElement;
  readonly #dropButton: HTMLButtonElement;
  /** 送るのを待っているファイル。取り込み中に落とされた分がここに積まれる。 */
  readonly #queue: File[] = [];
  /** 持っているアセットとクォータ。ログインしていなければ null。 */
  #library: AssetLibrary | null = null;
  #open = false;
  #busy = false;
  /**
   * 「持っているアセット」を開いているか。
   *
   * 一覧は書き換えのたびに組み直すので、`details` の開閉は要素の外に持たないと
   * **削除した拍子に折りたたまれる** (次の 1 件を消すたびに開き直すことになる)。
   */
  #libraryOpen = false;
  /** ファイルを掴んだまま窓の上にいる。落とせる先を光らせる。 */
  #dragging = false;

  constructor(container: HTMLElement, options: AssetsPanelOptions) {
    this.#container = container;
    this.#options = options;

    // 開くボタンは作品メニューの中 (#87 の段階 3)。器 (`container`) に残るものは
    // 無い — ドロワーは画面の直下に置くので、このパネルはどこからも浮いている。
    this.#toggle = makeMenuItem({
      id: "assets-toggle",
      icon: "image",
      label: "アセットを開く",
      onClick: () => this.toggle(),
    });

    this.#body = document.createElement("div");
    this.#body.className = "assets-panel-body";
    this.#body.id = "assets-panel-body";
    this.#body.setAttribute("role", "group");
    this.#body.setAttribute("aria-label", "アセット");
    this.#toggle.setAttribute("aria-controls", this.#body.id);

    this.#picker = document.createElement("input");
    this.#picker.type = "file";
    this.#picker.multiple = true;
    this.#picker.accept = ACCEPT;
    this.#picker.className = "assets-picker";
    this.#picker.id = "assets-picker";
    this.#picker.addEventListener("change", () => {
      const files = [...(this.#picker.files ?? [])];
      // 同じファイルを続けて選べるようにする (`change` は値が変わらないと来ない)。
      this.#picker.value = "";
      void this.#accept(files);
    });

    this.#dropButton = document.createElement("button");
    this.#dropButton.type = "button";
    this.#dropButton.className = "assets-drop";
    this.#dropButton.addEventListener("click", () => this.#picker.click());

    this.#content = document.createElement("div");
    this.#content.className = "assets-panel-content";
    this.#footer = document.createElement("div");
    this.#footer.className = "assets-panel-footer";

    this.#body.replaceChildren(
      this.#createHeader(),
      this.#content,
      this.#footer
    );

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !this.#open) return;
      event.stopPropagation();
      this.close();
    };
    this.#container.addEventListener("keydown", closeOnEscape);
    this.#body.addEventListener("keydown", closeOnEscape);

    // ドロワーは画面に対して置くパネルなので、DOM も画面の直下に置く (設定パネルと
    // 同じ理由 — 操作列の中に残すと、その z-index の層に潜る)。
    document.body.appendChild(this.#body);

    this.#listenForDrops();
    this.#render();
    this.#renderChrome();
  }

  /** ほかのドロワーが開いたら閉じる (#541 — 右端で重ならないように)。 */
  readonly #announceOpen = exclusiveDrawer(() => {
    if (this.#open) this.close();
  });

  open(): void {
    this.#announceOpen();
    this.#open = true;
    this.#renderChrome();
    // 開くたびに読み直す。手で書き換えた `assets.json` もこれで映る。
    this.#render();
    void this.#refreshLibrary();
  }

  close(): void {
    // 閉じたパネルは `inert` になるので、中にフォーカスが残ると行き場を失う。
    // 開くボタンは作品メニューの中にあり、メニューが閉じていれば押せない
    // (そのときは開閉ボタンへ戻る — #87 の段階 3)。
    if (this.#body.contains(document.activeElement)) {
      focusMenuOpener(this.#toggle);
    }
    this.#open = false;
    this.#renderChrome();
  }

  toggle(): void {
    if (this.#open) this.close();
    else this.open();
  }

  /** 作品メニューへ差す項目 (開くボタン)。 */
  get menuItem(): HTMLButtonElement {
    return this.#toggle;
  }

  /** 外から中身が変わったとき (作品の読み込み・取り込みの直後)。 */
  refresh(): void {
    this.#render();
  }

  dispose(): void {
    this.#container.replaceChildren();
    // ドロワーはコンテナの外 (body 直下) にあるので、一緒には消えない。
    this.#body.remove();
  }

  #renderChrome(): void {
    this.#body.classList.toggle("is-open", this.#open);
    // `hidden` では消さない (出入りを見せるパネル)。見えていない間にフォーカスと
    // 読み上げが届かないようにするのは `inert` の役目。
    this.#body.toggleAttribute("inert", !this.#open);
    this.#toggle.setAttribute("aria-expanded", String(this.#open));
    this.#toggle.classList.toggle("is-active", this.#open);
    setMenuItemLabel(
      this.#toggle,
      this.#open ? "アセットを閉じる" : "アセットを開く"
    );
  }

  #createHeader(): HTMLElement {
    const header = document.createElement("div");
    header.className = "assets-panel-header";

    const title = document.createElement("h2");
    title.className = "assets-panel-title";
    title.textContent = "アセット";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "assets-panel-close";
    // 記号 (×) は読み上げから外し、名前は title と aria-label が持つ。
    close.innerHTML = `<span aria-hidden="true">×</span>`;
    close.title = "アセットを閉じる";
    close.setAttribute("aria-label", "アセットを閉じる");
    close.addEventListener("click", () => this.close());

    header.replaceChildren(title, close);
    return header;
  }

  /** 一覧とクォータを組み直す。 */
  #render(): void {
    const state = readManifestState(this.#options.getFiles());

    this.#dropButton.disabled = this.#busy || state.kind === "invalid";
    this.#dropButton.textContent = this.#busy
      ? "アップロード中…"
      : "ここに落とすか、押して選ぶ";
    this.#dropButton.classList.toggle("is-dragging", this.#dragging);

    const nodes: Node[] = [this.#dropButton, this.#picker];

    if (state.kind === "invalid") {
      // 直すまで足すことも外すこともできない。理由はそのまま出す (3-2 の文言)。
      const invalid = document.createElement("p");
      invalid.className = "assets-invalid";
      invalid.setAttribute("role", "alert");
      invalid.textContent = `${state.message} (エディタで直してください)`;
      nodes.push(invalid);
    } else if (state.assets.length === 0) {
      const empty = document.createElement("p");
      empty.className = "assets-empty";
      empty.textContent =
        "まだアセットはありません。画像・音声・3D モデル・データ・フォントを置けます";
      nodes.push(empty);
    } else {
      const list = document.createElement("ul");
      list.className = "assets-list";
      for (const asset of state.assets) {
        list.appendChild(this.#createRow(asset));
      }
      nodes.push(list);
    }

    const library = this.#createLibrary();
    if (library !== null) nodes.push(library);

    this.#content.replaceChildren(...nodes);
    this.#renderFooter();
  }

  /**
   * アセット 1 件の行。
   *
   * 名前を主役にするのは、**コードから引くのがこの名前**だから
   * (`loadImage("cat.png")`)。sha256 は出さない — 64 桁を見て利用者にできることは
   * 無く、一覧が読めなくなるだけ。
   */
  #createRow(asset: ManifestAsset): HTMLElement {
    const row = document.createElement("li");
    row.className = "assets-row";
    // 掴む手掛かりは表示名ではなく属性で持つ (E2E の足掛かり)。
    row.dataset.asset = asset.name;

    const thumb = document.createElement("span");
    thumb.className = "assets-thumb";
    const origin = this.#options.assetsOrigin;
    if (origin !== null && isPreviewable(asset.entry.mime)) {
      const image = document.createElement("img");
      // 配信 URL をそのまま参照する (ADR 0014)。blob URL に落とすとメモリに載る。
      image.src = assetUrl(origin, asset.entry.sha256, asset.name);
      image.loading = "lazy";
      // 名前は隣に文字で出ている。読み上げに 2 度言わせない。
      image.alt = "";
      thumb.appendChild(image);
    } else {
      thumb.classList.add("is-badge");
      thumb.textContent = typeBadge(asset.entry.mime);
    }

    const name = document.createElement("span");
    name.className = "assets-name";
    name.textContent = asset.name;

    const size = document.createElement("span");
    size.className = "assets-size";
    size.textContent = formatBytes(asset.entry.size);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "assets-remove";
    remove.innerHTML = `<span aria-hidden="true">×</span>`;
    // 「削除」とは書かない。消えるのは作品からの参照だけで、実体も所有も残る
    // (手放す導線は 3-4b)。
    remove.title = `${asset.name} を作品から外す`;
    remove.setAttribute("aria-label", `${asset.name} を作品から外す`);
    remove.addEventListener("click", () => this.#remove(asset.name));

    row.replaceChildren(thumb, name, size, remove);
    return row;
  }

  /**
   * 持っているアセット (3-4b)。ログインしていない・1 つも無いなら出さない。
   *
   * 見出しを「使っていないアセット」にはしない。**サーバはどの作品がどの blob を
   * 使っているかをまだ知らない** (参照台帳は 3-5) ので、突き合わせられるのは今
   * 開いている作品だけ。ほかの作品で使っているものを「使っていない」と書くのは嘘になる。
   */
  #createLibrary(): HTMLElement | null {
    const library = this.#library;
    if (library === null || library.assets.length === 0) return null;

    const rows = libraryRows(library.assets, this.#options.getFiles());

    const details = document.createElement("details");
    details.className = "assets-owned";
    details.open = this.#libraryOpen;
    details.addEventListener("toggle", () => {
      this.#libraryOpen = details.open;
    });

    const summary = document.createElement("summary");
    summary.className = "assets-owned-summary";
    summary.textContent = `持っているアセット (${rows.length})`;

    const note = document.createElement("p");
    note.className = "assets-owned-note";
    // 「作品から外す」との違いと、ここで見えていない危険 (ほかの作品) を先に言う。
    note.textContent =
      "作品から外しても保管は続き、容量を使います。削除すると容量は空きますが、" +
      "ほかの作品で使っているアセットも並びます";

    const list = document.createElement("ul");
    list.className = "assets-owned-list";
    for (const row of rows) list.appendChild(this.#createLibraryRow(row));

    details.replaceChildren(summary, note, list);
    return details;
  }

  /**
   * 持っているアセット 1 件の行。
   *
   * 名前は出せない — **blob は名前を持たない** (名前は各作品の `assets.json` 側)。
   * 代わりに見本と形式・大きさ・持ち込んだ日で見分ける。今の作品で使っていれば、
   * その作品での名前を出す。
   */
  #createLibraryRow(row: LibraryRow): HTMLElement {
    const { asset, usedAs } = row;
    const item = document.createElement("li");
    item.className = "assets-owned-row";
    item.dataset.sha256 = asset.sha256;

    const thumb = document.createElement("span");
    thumb.className = "assets-thumb";
    const origin = this.#options.assetsOrigin;
    if (origin !== null && isPreviewable(asset.mime)) {
      const image = document.createElement("img");
      // 名前は引く鍵ではない (ADR 0014)。作品での名前が無いものは形式だけ添える。
      image.src = assetUrl(origin, asset.sha256, usedAs[0] ?? asset.sha256);
      image.loading = "lazy";
      image.alt = "";
      thumb.appendChild(image);
    } else {
      thumb.classList.add("is-badge");
      thumb.textContent = typeBadge(asset.mime);
    }

    const meta = document.createElement("span");
    meta.className = "assets-owned-meta";
    meta.textContent = `${typeBadge(asset.mime)} · ${formatBytes(asset.size)} · ${formatDate(asset.createdAt)}`;

    // 使用中の表示は右端ではなくメタの下。横に並べると、どちらも省略されて
    // 「PNG · 86B · 2026…」と「cat.pn…」の両方が読めなくなる。
    const body = document.createElement("span");
    body.className = "assets-owned-body";
    body.replaceChildren(meta);
    if (usedAs.length > 0) {
      const used = document.createElement("span");
      used.className = "assets-owned-used";
      used.textContent = `${usedAs.join("・")} で使用中`;
      body.appendChild(used);
    }

    const nodes: Node[] = [thumb, body];
    const release = this.#createReleaseButton(row);
    if (release !== null) nodes.push(release);

    item.replaceChildren(...nodes);
    return item;
  }

  /**
   * 削除ボタン。今の作品が使っているアセットには出さない (null)。
   *
   * 手放すと**次の保存で断られる** (マニフェストが指せるのは自分が所有している
   * blob だけ — 3-2)。手放した瞬間ではなく次に保存したときに壊れるので、気付ける
   * 形にならない。先に「作品から外す」を通してもらう。
   */
  #createReleaseButton(row: LibraryRow): HTMLElement | null {
    const { asset, usedAs } = row;
    if (usedAs.length > 0) return null;

    const release = document.createElement("button");
    release.type = "button";
    release.className = "assets-owned-release";
    release.textContent = "削除";
    release.title = "このアセットを削除して容量を空ける";
    release.disabled = this.#busy;
    release.addEventListener("click", () => {
      release.disabled = true;
      void this.#release(asset);
    });
    return release;
  }

  /**
   * 所有を手放す。
   *
   * ここは確認を挟む。作品から外すのは取り消せる (実体も所有も残る) が、こちらは
   * **同じ中身を手元から入れ直さないと戻らない**。
   *
   * ほかの作品での使用を警告しないのは、3-5a でサーバが参照台帳を見て断るように
   * なったため。起きないことを警告すると、確認そのものが読まれなくなる。
   */
  async #release(asset: AssetBlob): Promise<void> {
    if (
      !(await askConfirm({
        title: "このアセットを削除しますか",
        body:
          "削除して容量を空けます。戻すには同じファイルを" +
          "もう一度アップロードする必要があります。",
        confirmLabel: "削除する",
        danger: true,
      }))
    ) {
      this.#render();
      return;
    }

    const result = await releaseAsset(asset.sha256);
    if (!result.ok) {
      this.#options.onNotice(result.message, "error");
      // 消えていない・もう無いのどちらでも、正しい一覧は引き直さないと分からない。
      await this.#refreshLibrary();
      return;
    }

    this.#library = {
      assets: (this.#library?.assets ?? []).filter(
        (owned) => owned.sha256 !== asset.sha256
      ),
      usage: result.usage,
    };
    this.#render();
    this.#options.onNotice(
      `アセットを削除しました (${formatBytes(asset.size)} 空きました)`,
      "info"
    );
  }

  /** 使用量。ログインしていなければ、その旨だけを出す。 */
  #renderFooter(): void {
    const usage = this.#library?.usage ?? null;
    if (usage === null) {
      const notice = document.createElement("p");
      notice.className = "assets-quota-text";
      notice.textContent = "ログインするとアセットを追加できます";
      this.#footer.replaceChildren(notice);
      return;
    }

    const ratio = usage.quotaBytes === 0 ? 0 : usage.bytes / usage.quotaBytes;
    const percent = Math.min(100, Math.max(0, ratio * 100));

    const bar = document.createElement("div");
    bar.className = "assets-quota-bar";
    // 棒だけでは読み上げに届かない。値そのものを渡す。
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(usage.quotaBytes));
    bar.setAttribute("aria-valuenow", String(usage.bytes));
    bar.setAttribute("aria-label", "アセットの使用量");
    const fill = document.createElement("span");
    fill.className = "assets-quota-fill";
    fill.style.width = `${percent}%`;
    bar.appendChild(fill);

    const text = document.createElement("p");
    text.className = "assets-quota-text";
    // 表示は丸めた値なので、確かめる側 (E2E) には生の数を渡す。
    text.dataset.usedBytes = String(usage.bytes);
    text.textContent =
      `${formatBytes(usage.bytes)} / ${formatBytes(usage.quotaBytes)} を使用中` +
      ` (1 ファイル ${formatBytes(usage.maxAssetBytes)} まで)`;

    this.#footer.replaceChildren(bar, text);
  }

  async #refreshLibrary(): Promise<void> {
    this.#library = await fetchAssetLibrary();
    // 使用量だけでなく所有一覧も変わるので、パネルごと組み直す。
    this.#render();
  }

  /** 取り込み・削除の応答が返した使用量を映す (所有一覧は後で引き直す)。 */
  #setUsage(usage: AssetUsage): void {
    this.#library = { assets: this.#library?.assets ?? [], usage };
  }

  /**
   * 落とされた・選ばれたファイルを取り込む。
   *
   * **1 つずつ順に送る。** 並べて送ると、名前が空いているかの判断が互いの結果を
   * 見ないまま進み、2 つ目以降が同じ名前に着く。
   *
   * 送っている最中に落とされた分は**待ち行列に積む**。走っているループが続けて
   * 処理するので、上げ切るまでの数秒に落としたファイルが黙って消えることはない。
   */
  async #accept(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    this.#queue.push(...files);
    if (this.#busy) return;

    this.#busy = true;
    this.#render();

    const added: string[] = [];
    try {
      if (this.#library === null) {
        // 閉じたまま落とされたときのために、ここでも一度引き直す。
        await this.#refreshLibrary();
      }
      if (this.#library === null) {
        this.#queue.length = 0;
        this.#options.onNotice("ログインするとアセットを追加できます", "error");
        return;
      }

      for (
        let file = this.#queue.shift();
        file !== undefined;
        file = this.#queue.shift()
      ) {
        const result = await uploadAsset(file);
        if (!result.ok) {
          this.#options.onNotice(result.message, "error");
          continue;
        }
        this.#setUsage(result.usage);

        const edit = addAsset(
          this.#options.getFiles(),
          file.name,
          result.entry
        );
        if (!edit.ok) {
          this.#options.onNotice(edit.message, "error");
          continue;
        }
        // 書き戻しは 1 件ずつ。次の 1 件はこの結果を読んでから名前を決める。
        if (!edit.unchanged) this.#options.onWrite(edit.content);
        added.push(
          edit.name === file.name.trim()
            ? edit.name
            : `${file.name} を ${edit.name} として`
        );
      }
    } finally {
      this.#busy = false;
      this.#render();
    }

    if (added.length > 0) {
      this.#options.onNotice(`${added.join("・")} を追加しました`, "success");
    }
    // 足したものは所有一覧にも並ぶ。応答が返すのは使用量だけなので引き直す。
    await this.#refreshLibrary();
  }

  /**
   * 作品からアセットを外す。
   *
   * 確認は挟まない。**取り消せる操作**だから — 実体も所有も残るので、同じものを
   * 落とし直せば転送なしで戻る (ADR 0003 の dedup)。
   */
  #remove(name: string): void {
    const edit = removeAsset(this.#options.getFiles(), name);
    if (!edit.ok) {
      this.#options.onNotice(edit.message, "error");
      return;
    }
    this.#options.onWrite(edit.content);
    this.#render();
    this.#options.onNotice(`${name} を作品から外しました`, "info");
  }

  /**
   * 窓に落とされたファイルを受ける。
   *
   * `preventDefault` を欠かすと、ブラウザが落とされたファイルを**そのページで
   * 開く**。書きかけのスケッチごと画面が飛ぶので、ドロワーの開閉に関わらず窓で
   * 受け止める。ファイルを伴わない drag (Monaco の中の文字の移動) には触らない。
   */
  #listenForDrops(): void {
    const hasFiles = (event: DragEvent): boolean =>
      event.dataTransfer?.types.includes("Files") ?? false;

    window.addEventListener("dragover", (event) => {
      if (!hasFiles(event)) return;
      // `dragover` を止め続けている間だけ drop が来る (仕様)。
      event.preventDefault();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy";
      this.#setDragging(true);
    });

    window.addEventListener("dragleave", (event) => {
      // 窓の外へ出たときだけ消す (要素をまたぐたびに来るので、それは無視する)。
      if (event.relatedTarget !== null) return;
      this.#setDragging(false);
    });

    window.addEventListener("drop", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      this.#setDragging(false);
      // 落とした先が見えるように開く。取り込みの結果もここに出る。
      this.open();
      void this.#accept([...(event.dataTransfer?.files ?? [])]);
    });
  }

  #setDragging(dragging: boolean): void {
    if (this.#dragging === dragging) return;
    this.#dragging = dragging;
    this.#dropButton.classList.toggle("is-dragging", dragging);
  }
}
