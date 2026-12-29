/**
 * 作品ページの動く部分 (Phase 2-4 / 4-2)。
 *
 * 最初の中身は SSR が `<pre data-file>` に出しているので、**開いた時点では
 * 取りに行かない**。DOM から集めて実行に回すだけで、同じコードをページに二重に
 * 載せずに済み、JS が動かない環境でもコードは読める。
 *
 * 4-2 で「作者が版を進めたら追従する」が加わった。追従のときだけは中身を取りに行く
 * (`/api/sketches/:id/revisions/:rev`) — ページ全体を読み直すと、閲覧者が見ている
 * 位置も開いているファイルも失われる。
 *
 * #399 で「閲覧者がシークバーで版を行き来する」が加わった (ADR 0062)。差し替えの道は
 * 追従と同じで、**取った版はページの中で覚えておく** (`RevisionCache`)。覚える量には
 * 件数と容量の上限があり、画面に出ている版と実行中の版だけは手放さない (#912 / ADR 0142)。
 * どの版をいつ見せるかと URL はシークバー (`revision-scrubber.ts`) が持つ。
 *
 * エディタ (Monaco) は積まない。閲覧に 943KB を配るのは割に合わない (#18)。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";
import "../../styles/sketch-view.css";
import "../../styles/sketch-work.css";

import {
  assetUrlsForFiles,
  parseSketchFiles,
  SKETCH_ALLOW,
  SKETCH_VIEW_ALLOW,
  type GatedFeature,
  type SketchFiles,
} from "@p5stage/shared";

import { viewerCountView } from "../../lib/live/viewers";
import { initialFileName, orderedFileNames } from "../../lib/sketches/content";
import { permissionGateLabel } from "../../lib/sketches/permission-gate";
import {
  appendHead,
  RevisionCache,
  scrubTimeline,
  type ScrubEntry,
} from "../../lib/sketches/revision-scrub";
import { OLDER_REVISIONS_PAGE_LIMIT } from "../../lib/sketches/revision-view";
import { PreviewHost } from "../preview-host";
import type { ArtInk } from "../ui/art-ink";
import { askConfirm } from "../ui/confirm-dialog";

import { startSketchCodeInk } from "./code-ink";
import { HistoryList } from "./history-list";
import {
  LiveClient,
  olderRevisionsUrl,
  revisionUrl,
  type LiveState,
} from "./live-client";
import { ReactionFeed } from "./reaction-feed";
import { ReactionPicker } from "./reaction-picker";
import { fetchNotes, saveNote } from "./revision-notes";
import { RestoreError, restoreRevision } from "./restore-revision";
import {
  formatForViewer,
  RevisionScrubber,
  type OlderPage,
  type ShowResult,
} from "./revision-scrubber";
import { mountSketchCards } from "./sketch-cards";

const t = sketchMessages(pageLocale());

/**
 * SSR が出したコード塊。
 *
 * クラスで絞る。`[data-file]` だけだと、タブ (同じ属性を持つ) まで含めてしまう。
 */
function codeBlocks(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("pre.sketch-file[data-file]")];
}

/** DOM に出ている中身をファイル構成へ戻す。 */
/**
 * 履歴のリンク (SSR) から版の並びを読む。新しい順。
 *
 * 値を別の JSON で二重に持たない — リンクそのものが JS 無しの道で、シークバーは
 * それを置き換えるだけ。
 */
function historyEntries(root: HTMLElement): ScrubEntry[] {
  const entries: ScrubEntry[] = [];
  for (const link of root.querySelectorAll<HTMLElement>(
    ".sketch-history-item a[data-revision]"
  )) {
    const revision = link.dataset.revision;
    const createdAt = Number(link.dataset.createdAt);
    if (revision === undefined || !Number.isFinite(createdAt)) continue;
    entries.push({
      revision,
      createdAt,
      sessionEnd: link.dataset.sessionEnd !== undefined,
      note: link.dataset.note,
    });
  }
  return entries;
}

/**
 * 今は開けない版 (版の API の 503 — GitHub から取れない・混み合っている — ADR 0109)。
 * 遷移しても同じ理由で開けないので、ページを移らず前の版のまま留まる。
 */
class RevisionUnavailable extends Error {}

/** 版の中身を取る。取れなければ投げる。 */
async function fetchRevision(
  sketchId: string,
  revision: string
): Promise<SketchFiles> {
  const response = await fetch(revisionUrl(sketchId, revision));
  if (response.status === 503) {
    throw new RevisionUnavailable("今はこの版を開けません");
  }
  if (!response.ok) throw new Error(`版を取得できません (${response.status})`);

  const body = (await response.json()) as { files?: unknown };
  // 自分たちのサーバからの応答だが、実行に回る値なので形を確かめる。
  const files = parseSketchFiles(body.files);
  if (files === null) throw new Error("版の中身を解釈できません");
  return files;
}

/**
 * 左端の先の古い版の一覧を取る (#702)。1 回に 100 件まで並べ足す — 授業の 1 コマで数百版になるので、
 * 20 件ずつでは書き始めた所へ着くまでに何十回も左端へ動かすことになる (#914)。
 * 取れなければ投げる (シークバーが「今はこれより古い版を開けません」を出し、しばらく後に取り直す)。
 */
async function fetchOlder(
  sketchId: string,
  before: string
): Promise<OlderPage> {
  const response = await fetch(
    olderRevisionsUrl(sketchId, before, OLDER_REVISIONS_PAGE_LIMIT)
  );
  if (!response.ok) {
    throw new Error(`古い版の一覧を取得できません (${response.status})`);
  }
  const body = (await response.json()) as {
    revisions?: unknown;
    more?: unknown;
  };
  if (!Array.isArray(body.revisions)) {
    throw new Error("古い版の一覧を解釈できません");
  }
  const entries: ScrubEntry[] = [];
  for (const item of body.revisions as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { revision, createdAt, source, sessionEnd, note } = item as Record<
      string,
      unknown
    >;
    if (typeof revision !== "string" || typeof createdAt !== "number") continue;
    entries.push({
      revision,
      createdAt,
      source: source === "gist" ? "gist" : "copy",
      sessionEnd: sessionEnd === true,
      note: typeof note === "string" ? note : undefined,
    });
  }
  return { entries, more: body.more === true };
}

/** スタジオに提出した版 (見る人が見られるものだけ — #915)。取れなければ投げる。 */
async function fetchSubmissions(
  sketchId: string
): Promise<{ revision: string; title: string }[]> {
  const response = await fetch(
    `/api/sketches/${encodeURIComponent(sketchId)}/submissions`,
    { cache: "no-store" }
  );
  if (!response.ok) {
    throw new Error(`提出の印を取得できません (${response.status})`);
  }
  const body = (await response.json()) as { submissions?: unknown };
  if (!Array.isArray(body.submissions)) return [];
  return (body.submissions as unknown[]).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { revision, title } = item as Record<string, unknown>;
    return typeof revision === "string" && typeof title === "string"
      ? [{ revision, title }]
      : [];
  });
}

/** 表示中のファイル。 */
export function collectFiles(blocks: Iterable<HTMLElement>): SketchFiles {
  const files: Record<string, string> = {};
  for (const block of blocks) {
    const name = block.dataset.file;
    if (name === undefined) continue;
    files[name] = block.textContent ?? "";
  }
  return files;
}

export interface SketchViewOptions {
  /**
   * 作品が画面に出た (ランナーの `rendered`)。追従で版が進むたびにも呼ばれる。
   *
   * 閲覧の知らせ (`view-beacon.ts`) が「動いた」の起点に使う。
   */
  onRendered?(): void;
  /**
   * 作品の顔がまだ無いページ (#718) に、初めて中身が届いた。表示モードを当てるのはここから
   * (届くまでは既定の「作品」のまま、空のコード欄を重ねも並べもしない)。
   */
  onReveal?(): void;
  /** 別の版の中身を画面に出した (版の行き来と、作者の保存への追従)。 */
  onFiles?(files: SketchFiles): void;
  /** 版のシークバーを立てた (過去の版を選べる表示になった — 研究用の統計 #826)。 */
  onRevisionsAvailable?(): void;
  /**
   * 閲覧者が明示的に版を選んだ (つまみ・履歴の一覧・「最新の版へ」)。`back` は最新からいくつ前かで、
   * 最新なら 0。「戻る」・作者の保存への追従では呼ばない。
   */
  onRevisionPicked?(back: number): void;
}

export class SketchView {
  readonly #root: HTMLElement;
  readonly #options: SketchViewOptions;
  readonly #codeHost: HTMLElement | null;
  readonly #tabHost: HTMLElement | null;
  readonly #assetsOrigin: string | null;
  readonly #tabs = new Map<string, HTMLButtonElement>();

  #blocks: HTMLElement[];
  #active: string | null;
  #host: PreviewHost | null = null;
  #ink: ArtInk | null = null;
  #live: LiveClient | null = null;

  /** 取った版の中身 (ADR 0062)。追従もシークバーも同じものを引く。 */
  readonly #cache: RevisionCache;
  /** 作品の最新の版。作者の保存の知らせで進む。 */
  #head: string | null;
  /** コード領域に出ている版。 */
  #viewing: string | null;
  /** 実行領域で動いている版。シークバーを動かしている間はコード領域より遅れる。 */
  #running: string | null;
  /** 差し替えの要求の通し番号。遅れて着いた古い要求を画面に出さない。 */
  #seq = 0;
  #scrubber: RevisionScrubber | null = null;
  #history: HistoryList | null = null;
  #timeline: ScrubEntry[] = [];
  /** 版と反応の札の出し入れ (#505)。作品の上の動きはランナーの知らせで受ける。 */
  readonly #cards: ReturnType<typeof mountSketchCards>;
  /**
   * 閲覧者がカメラ・マイク・MIDI を許したか (#627)。許すまでは委譲しない。
   * 覚えるのはこのページを開いている間だけ (作品をまたいで効かせないため、端末にも残さない)。
   */
  #granted = false;
  /** 作品が使おうとして断られた機能。許す操作の文言に使う。 */
  readonly #blocked = new Set<GatedFeature>();
  /** 許す操作の置き場。断られるまでは作らない。 */
  #gate: HTMLElement | null = null;

  constructor(root: HTMLElement, options: SketchViewOptions = {}) {
    this.#root = root;
    this.#options = options;
    this.#blocks = codeBlocks(root);
    this.#active = root.dataset.activeFile ?? null;
    this.#codeHost = root.querySelector<HTMLElement>(".sketch-code");
    this.#tabHost = root.querySelector<HTMLElement>("#sketch-tabs");
    this.#assetsOrigin = root.dataset.assetsOrigin ?? null;
    this.#head = root.dataset.headRevision ?? null;
    this.#viewing = root.dataset.revision ?? null;
    this.#running = this.#viewing;

    const sketchId = root.dataset.sketchId ?? "";
    this.#cache = new RevisionCache(
      (revision) => fetchRevision(sketchId, revision),
      {
        // 画面に出ている版と実行中の版は手放さない (#912)。取っている最中の版と、
        // いま取れた版 (これから出す版) はキャッシュが自分で守る。
        pinned: () => [this.#viewing, this.#running],
      }
    );
    // 開いた時点の版は DOM にある。戻ってきたときに取り直さない。
    if (this.#viewing !== null && this.#blocks.length > 0) {
      this.#cache.seed(this.#viewing, collectFiles(this.#blocks));
    }

    this.#cards = mountSketchCards(root);
    this.#buildTabs();
    this.#run();
    this.#mountScrubber();
    this.#subscribe();
  }

  /**
   * 「この版に戻す」を、過去の版の札に足す (#1555)。見ているのが作者だと分かってから呼ぶ
   * (HTML は誰にも同じ — ADR 0011)。凍結した作品と、中身を開けていない版には出さない。
   */
  offerRestore(): void {
    const banner = this.#root.querySelector<HTMLElement>("#sketch-past");
    if (banner === null || this.#root.dataset.frozen !== undefined) return;
    if (this.#viewing === null || this.#blocks.length === 0) return;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "sketch-past-restore";
    button.textContent = t.restore;
    button.addEventListener("click", () => void this.#restore(banner));
    banner.appendChild(button);
  }

  /**
   * スタジオに提出した版の印を、シークバーに付ける (#915)。ログインしていると分かってから呼ぶ。
   * 取れなければ印が出ないだけで、閲覧は変わらない。
   */
  async showSubmissions(): Promise<void> {
    if (this.#scrubber === null) return;
    const submissions = await fetchSubmissions(
      this.#root.dataset.sketchId ?? ""
    ).catch(() => []);
    this.#scrubber.setSubmissions(submissions);
  }

  /**
   * 版のメモを書けるようにする (#1566)。見ているのが作者だと分かってから呼ぶ。今の文は共有キャッシュを
   * 通さずに引き直す。引けなければ書かせない (古い文を直させると、新しい文を消す)。
   */
  async offerNotes(): Promise<void> {
    const scrubber = this.#scrubber;
    if (scrubber?.takesNotes !== true) return;
    const sketchId = this.#root.dataset.sketchId ?? "";
    const notes = await fetchNotes(sketchId).catch(() => null);
    if (notes === null) return;
    scrubber.offerNotes(notes, (revision, note) =>
      saveNote(sketchId, revision, note)
    );
  }

  /** 確かめてから戻す。戻せなければダイアログの中で理由を言い、開いたままにする。 */
  async #restore(banner: HTMLElement): Promise<void> {
    const revision = this.#viewing;
    if (revision === null) return;
    await askConfirm({
      title: t.restoreTitle,
      body: t.restoreBody(banner.querySelector("time")?.textContent ?? ""),
      confirmLabel: t.restoreConfirm,
      run: async () => {
        try {
          const saved = await restoreRevision(
            this.#root.dataset.sketchId ?? "",
            revision
          );
          this.#showRestored(saved.revision, saved.files);
          return null;
        } catch (error) {
          return error instanceof RestoreError
            ? error.message
            : t.restoreFailed;
        }
      },
    });
  }

  /** 戻してできた最新の版へ移る。シークバーが無いページでは開き直す。 */
  #showRestored(revision: string, files: SketchFiles): void {
    if (this.#scrubber === null) {
      const latest = this.#root.querySelector<HTMLAnchorElement>(
        "#sketch-past-latest"
      );
      window.location.assign(latest?.href ?? window.location.pathname);
      return;
    }
    this.#cache.seed(revision, files);
    this.#advanceHead(
      { revision, createdAt: Date.now(), sessionEnd: true },
      false
    );
    this.#scrubber.goToHead();
  }

  /** 購読を止める。 */
  dispose(): void {
    this.#live?.dispose();
    this.#live = null;
    this.#cards.dispose();
  }

  /**
   * 実行面を出せるページか (実行面の器と実行環境のオリジンがある)。
   *
   * 作品の顔がまだ無いページ (`data-awaiting` — #718) も器はあるので true。
   */
  #canRun(): boolean {
    return (
      this.#root.querySelector("#stage") !== null &&
      Boolean(this.#root.dataset.previewOrigin)
    );
  }

  /** 開いた時点の中身があれば、実行環境につないで動かす。 */
  #run(): void {
    if (this.#blocks.length === 0) return;
    this.#execute(collectFiles(this.#blocks));
  }

  /**
   * 実行環境 (iframe) を用意する。**最初に動かすときに作る** — 顔がまだ無いページでは、
   * 中身が届かない閲覧者に空の iframe を置かない (#718)。
   */
  #ensureHost(): PreviewHost | null {
    if (this.#host !== null) return this.#host;
    const stage = this.#root.querySelector<HTMLElement>("#stage");
    const previewOrigin = this.#root.dataset.previewOrigin;
    if (stage === null || !previewOrigin) return null;

    // **ホストは持ち続ける。** 追従のたびに iframe を作り直すと、そのつど
    // ランナーとのハンドシェイクからやり直しになる (`run` は世代を進めて差し替えるだけ)。
    this.#host = new PreviewHost(stage, {
      previewOrigin,
      // カメラ・マイク・MIDI は閲覧者が許すまで委譲しない (#627)。
      allow: SKETCH_VIEW_ALLOW,
      onRendered: () => this.#options.onRendered?.(),
      onLuma: (luma) => this.#ink?.answer(luma),
      // 作品の上で手が動いた (#505)。古いランナーからは来ず、帯や札の上の動きだけで出る。
      onActivity: () => this.#cards.sketchActivity(),
      onPermissionBlocked: (features) => this.#offerPermission(stage, features),
    });
    this.#ink = this.#adaptCode(stage, this.#host);
    return this.#host;
  }

  /** 作品に重ねたコードの色を、作品の明るさに合わせる (#1276)。重ねている間だけ動く。 */
  #adaptCode(stage: HTMLElement, host: PreviewHost): ArtInk | null {
    const code = this.#codeHost;
    if (code === null) return null;
    return startSketchCodeInk({
      root: this.#root,
      stage,
      code,
      blocks: () => this.#blocks,
      request: () => host.requestLuma(),
    });
  }

  /**
   * 作品が委譲されていない機能を使おうとした (#627)。作品の上に許す操作を出す。
   *
   * 押すまでは何も委譲しない。押したら委譲を広げて読み込み直し、同じ版を動かし直す。
   * そのあとの可否はブラウザ自身の許可のプロンプトに任せる。許した後に来た知らせ
   * (閲覧者がプロンプトで断ったなど) では出し直さない。
   */
  #offerPermission(
    stage: HTMLElement,
    features: readonly GatedFeature[]
  ): void {
    if (this.#granted) return;
    for (const feature of features) this.#blocked.add(feature);

    if (this.#gate === null) {
      const gate = document.createElement("div");
      gate.className = "sketch-permission";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button-primary sketch-permission-grant";
      button.addEventListener("click", () => this.#grantPermission());
      gate.appendChild(button);
      stage.appendChild(gate);
      this.#gate = gate;
    }
    const button = this.#gate.querySelector("button");
    if (button !== null)
      button.textContent = permissionGateLabel(this.#blocked, pageLocale());
  }

  #grantPermission(): void {
    if (this.#granted) return;
    this.#granted = true;
    this.#gate?.remove();
    this.#gate = null;
    this.#host?.reload(SKETCH_ALLOW);
  }

  /** 実行に回す。アセットの解決はエディタと同じ道を通る (ADR 0014)。 */
  #execute(files: SketchFiles): void {
    // 作品ページに演出は要らない。開いた時点の姿が出ればよい。
    this.#ensureHost()?.run(
      files,
      assetUrlsForFiles(files, this.#assetsOrigin)
    );
  }

  /**
   * 作者の保存に追従する (Phase 4-2)。
   *
   * 購読するのは**中身が出ている**ときと、作品の顔がまだ無いとき (`data-live` はサーバが
   * その条件で出す — #718)。顔が無いページでも、作者には繋いだ直後の追い付きで最新が届く。
   *
   * 過去の版を開いている閲覧者も繋ぐ (#399 / ADR 0062)。シークバーで最新へ戻れるので、
   * 最新が進んだことは知っておく必要がある。**画面は勝手に動かさない** — 動かすのは
   * 最新を見ているときだけ (`#applyHead`)。
   */
  #subscribe(): void {
    const sketchId = this.#root.dataset.sketchId;
    if (this.#root.dataset.live !== "1" || !sketchId) return;
    if (this.#codeHost === null || !this.#canRun()) return;

    const reactions = this.#mountReactions();
    this.#live = new LiveClient({
      sketchId,
      // 知らせと比べるのは**最新の版**。過去の版を見ている間も、最新が進んだことは知る。
      revision: this.#head,
      applyRevision: (revision) => this.#applyHead(revision),
      onState: (state) => this.#showState(state),
      onBroadcast: (live, viewers) => this.#showBroadcast(live, viewers),
      onReactions: (open) => reactions?.picker.setOpen(open),
      onReaction: (reaction) => reactions?.feed.show(reaction),
    });
  }

  /**
   * リアクションの置き場 (#206 / ADR 0039)。画面の右下に、届いたものの流れと送る
   * ボタンを重ねる。
   *
   * 置くのは「ライブ」のインジケータの器がある作品 (追従していて、ライブにできる
   * 作品) だけ — それ以外の作品はリアクションを受け付けない。送るボタンは受け付け中かつ送れる人
   * (ログインしていて作者本人ではない — 判断はサーバ) にだけ出る。実行 iframe の
   * 中には入れない (別オリジン — 要件 5.1)。
   */
  #mountReactions(): { feed: ReactionFeed; picker: ReactionPicker } | null {
    if (this.#root.dataset.broadcasting === undefined) return null;
    const dock = document.createElement("div");
    dock.className = "sketch-reactions";
    const feed = new ReactionFeed(dock);
    const picker = new ReactionPicker(dock, {
      onSend: (kind) => this.#live?.react(kind) ?? false,
    });
    this.#root.appendChild(dock);
    return { feed, picker };
  }

  /**
   * 作者が保存して最新の版が進んだ (Phase 4-2)。
   *
   * **最新を見ている人だけ画面を動かす。** 過去の版を見ている人は最新が進んだことを
   * 覚えるだけで、シークバーの右端に足す (ADR 0017 の「勝手に動かさない」— ADR 0062)。
   *
   * 取れなければ投げる。LiveClient はその版を覚えず、間を空けてもう一度来る
   * (そのときも「最新を見ている」と判断できるよう、取れるまで `#head` を進めない)。
   */
  async #applyHead(revision: string): Promise<void> {
    const entry = { revision, createdAt: Date.now() };
    const following = this.#viewing === this.#head;
    if (!following) {
      this.#advanceHead(entry, false);
      return;
    }

    const seq = ++this.#seq;
    const files = await this.#cache.get(revision);
    // 取っている間に閲覧者がシークバーを動かした。最新が進んだことだけ覚える。
    if (seq !== this.#seq) {
      this.#advanceHead(entry, false);
      return;
    }
    this.#advanceHead(entry, true);
    this.#present(revision, files, true);
  }

  #advanceHead(entry: ScrubEntry, follow: boolean): void {
    this.#head = entry.revision;
    this.#root.dataset.headRevision = entry.revision;
    if (this.#scrubber !== null) {
      this.#timeline = appendHead(
        this.#timeline,
        entry,
        follow ? null : this.#scrubber.pointed
      );
      this.#scrubber.setTimeline(this.#timeline, follow);
    }
    this.#syncChrome();
  }

  /**
   * シークバーが選んだ版を見せる。`run` なら実行もし直す。
   *
   * 出したら true。後から来た要求に追い越されたら出さずに false。取れなければ投げる。
   */
  async #showRevision(revision: string, run: boolean): Promise<ShowResult> {
    const seq = ++this.#seq;
    let files: SketchFiles;
    try {
      files = await this.#cache.get(revision);
    } catch (error) {
      if (seq !== this.#seq) return "superseded";
      if (error instanceof RevisionUnavailable) return "unavailable";
      // 一度出せたが手放した版が取り直せない (#912)。ライブが終わって編集中の版が
      // 伏せられた・公開範囲が変わったなど、遷移しても開けないので前の版のまま留まる。
      if (this.#cache.wasEvicted(revision)) return "unavailable";
      throw error;
    }
    if (seq !== this.#seq) return "superseded";
    this.#present(revision, files, run);
    return "shown";
  }

  /** 取れた版を画面に出す。同じ版を組み直したり、走らせ直したりはしない。 */
  #present(revision: string, files: SketchFiles, run: boolean): void {
    this.#reveal();
    if (revision !== this.#viewing) {
      this.#render(files);
      this.#options.onFiles?.(files);
      this.#viewing = revision;
      this.#root.dataset.revision = revision;
    }
    if (run && revision !== this.#running) {
      this.#execute(files);
      this.#running = revision;
    }
    this.#syncChrome();
  }

  /**
   * 作品の顔がまだ無いページ (#718) に、初めて中身が届いた。「まだ保存されていません」の
   * 札を下ろし、隠していた表示モードの切り替えを出す。
   */
  #reveal(): void {
    if (this.#root.dataset.awaiting === undefined) return;
    delete this.#root.dataset.awaiting;
    this.#root.querySelector(".sketch-notice")?.remove();
    const viewMode = this.#root.querySelector<HTMLElement>("#sketch-view-mode");
    if (viewMode !== null) viewMode.hidden = false;
    this.#options.onReveal?.();
  }

  /**
   * シークバー (#399)。履歴の一覧もこれに合わせて動かす。
   *
   * 出すのは、差し替える先 (コード領域) があり、最新の版が右端に来るときだけ
   * (`scrubTimeline`)。出せないときは今までどおり履歴のリンクで遷移する。
   *
   * 左端まで動かしたら、さらに古い版の一覧を取って左へ伸ばす (#702 / ADR 0109 決定 6)。
   * 伸ばした版は履歴の一覧にも足す。凍結した作品は最後の版しか開けないので取りに行かない。
   */
  #mountScrubber(): void {
    const host = this.#root.querySelector<HTMLElement>("#sketch-scrub");
    if (host === null || this.#codeHost === null || this.#viewing === null) {
      return;
    }
    const timeline = scrubTimeline(historyEntries(this.#root), this.#head);
    if (timeline === null) return;
    if (!timeline.some((entry) => entry.revision === this.#viewing)) return;

    this.#timeline = timeline;
    const sketchId = this.#root.dataset.sketchId ?? "";
    this.#scrubber = new RevisionScrubber(host, {
      timeline,
      viewing: this.#viewing,
      show: (revision, run) => this.#showRevision(revision, run),
      loadOlder: (before) => fetchOlder(sketchId, before),
      moreOlder: this.#root.dataset.frozen === undefined,
      onExtend: (extended) => {
        this.#timeline = [...extended];
        this.#syncChrome();
      },
      onPick: (revision) => {
        const at = this.#timeline.findIndex(
          (entry) => entry.revision === revision
        );
        this.#options.onRevisionPicked?.(this.#timeline.length - 1 - at);
      },
    });
    this.#options.onRevisionsAvailable?.();

    // 履歴のドロワー (#712)。押したらその場で差し替え、印を追従させる。
    const list = this.#root.querySelector<HTMLElement>(".sketch-history-list");
    if (list !== null) {
      this.#history = new HistoryList(list, (revision) =>
        this.#scrubber?.goTo(revision)
      );
    }

    // 帯の「最新の版へ」もその場で戻す (リンクは JS 無しの道として残る)。
    this.#root
      .querySelector<HTMLAnchorElement>("#sketch-past-latest")
      ?.addEventListener("click", (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
        if (event.shiftKey || event.altKey) return;
        event.preventDefault();
        this.#scrubber?.goToHead();
      });

    this.#syncChrome();
  }

  /**
   * 見ている版に合わせて、ページの版ごとの表示を揃える。
   *
   * 最初の姿は SSR が出している。シークバーが無いページでは版が動かないので触らない。
   *
   * - `data-past` … 派生・削除のボタン、ライブのインジケータ、リアクションを CSS が隠す
   * - 過去の版の帯 (いつのコピーか)
   * - Gist へのリンク (過去の版なら `/<sha>` を足す)
   */
  #syncChrome(): void {
    if (this.#scrubber === null || this.#viewing === null) return;
    const past = this.#viewing !== this.#head;
    if (this.#head !== null) {
      this.#history?.render(this.#timeline, this.#viewing, this.#head);
    }

    if (past) this.#root.dataset.past = "1";
    else delete this.#root.dataset.past;

    const banner = this.#root.querySelector<HTMLElement>("#sketch-past");
    if (banner !== null) {
      banner.hidden = !past;
      const entry = this.#scrubber.entryOf(this.#viewing);
      const time = banner.querySelector<HTMLTimeElement>("time");
      if (past && time !== null && entry !== null) {
        time.dateTime = new Date(entry.createdAt).toISOString();
        time.textContent = formatForViewer(entry.createdAt);
      }
      // Gist から並べた版の時刻はコミット時刻 (#701 の SSR と同じ言い方)。
      const source = banner.querySelector<HTMLElement>(".sketch-past-source");
      if (past && source !== null && entry !== null) {
        source.textContent = entry.source === "gist" ? t.fromGist : t.fromCopy;
      }
    }

    const gist = this.#root.querySelector<HTMLAnchorElement>("#sketch-gist");
    const base = gist?.dataset.gistBase;
    if (gist != null && base !== undefined) {
      gist.href = past ? `${base}/${this.#viewing}` : base;
    }
  }

  /**
   * コード表示を新しい中身で組み直す。
   *
   * 開いているファイルは**名前で引き継ぐ**。追従のたびに先頭へ戻ると、
   * 作者が別のファイルを直している間、閲覧者は読んでいた場所を毎回見失う。
   */
  #render(files: SketchFiles): void {
    const host = this.#codeHost;
    if (host === null) return;

    const names = orderedFileNames(files);
    this.#active =
      this.#active !== null && names.includes(this.#active)
        ? this.#active
        : initialFileName(files);

    // 読んでいた位置も引き継ぐ。版を見比べるとき、同じ箇所が並んで見えるように。
    const previous = this.#blocks.find(
      (block) => block.dataset.file === this.#active
    );
    const scrollTop = previous?.scrollTop ?? 0;

    for (const block of this.#blocks) block.remove();
    this.#blocks = names.map((name) => {
      const block = document.createElement("pre");
      // `is-swapped` は差し替えたことを短いフェードで見せる (styles/sketch-work.css)。
      block.className = "sketch-file is-swapped";
      block.dataset.file = name;
      // `textContent` なので中身は解釈されない (他者のコードを埋めても安全)。
      block.textContent = files[name] ?? "";
      host.appendChild(block);
      return block;
    });

    this.#buildTabs();
    const active = this.#blocks.find(
      (block) => block.dataset.file === this.#active
    );
    if (active !== undefined) active.scrollTop = scrollTop;
  }

  /** タブを組み直す。ファイルが 1 つなら選ぶものが無い。 */
  #buildTabs(): void {
    const host = this.#tabHost;
    if (host === null) return;

    for (const tab of this.#tabs.values()) tab.remove();
    this.#tabs.clear();

    if (this.#blocks.length < 2) {
      host.removeAttribute("role");
      this.#applySelection();
      return;
    }

    host.setAttribute("role", "tablist");
    for (const block of this.#blocks) {
      const name = block.dataset.file;
      if (name === undefined) continue;

      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "sketch-tab";
      tab.dataset.file = name;
      tab.textContent = name;
      tab.setAttribute("role", "tab");
      tab.addEventListener("click", () => this.#select(name));

      this.#tabs.set(name, tab);
      host.appendChild(tab);
    }
    this.#applySelection();
  }

  #select(name: string): void {
    this.#active = name;
    this.#applySelection();
  }

  #applySelection(): void {
    for (const block of this.#blocks) {
      block.hidden = block.dataset.file !== this.#active;
    }
    for (const [name, tab] of this.#tabs) {
      tab.setAttribute("aria-selected", String(name === this.#active));
    }
  }

  /** 追従しているかを画面に出す。インジケータは CSS が `data-live-state` から描く。 */
  #showState(state: LiveState): void {
    this.#root.dataset.liveState = state;
    // 切れている間の数は古い。繋ぎ直せば DO が今の数を送ってくる。
    if (state !== "live") this.#showViewers(null);
  }

  /**
   * 作者がいまライブ中かを画面に出す (#205)。インジケータは CSS が
   * `data-broadcasting` から描く。
   *
   * 最初の値は SSR が `live_since` から入れている (共有キャッシュで最大 60 秒古い)。
   * チャネルの知らせはそれを今の姿で上書きする。
   *
   * **SSR が属性を置いていないページでは何もしない。** インジケータの器はサーバが
   * ライブにできる作品 (公開・凍結していない) にしか置かず、限定公開の作品ページも
   * チャネルには繋ぐので、知らせ自体は届く。ここで公開範囲を判断し直さず、器の有無に従う。
   */
  #showBroadcast(live: boolean, viewers: number | null): void {
    if (this.#root.dataset.broadcasting === undefined) return;
    this.#root.dataset.broadcasting = live ? "1" : "0";
    this.#showViewers(live ? viewers : null);
  }

  /**
   * 今この作品を見ている数を「ライブ」のインジケータの中に出す (#205 第 4 段)。
   *
   * 器 (`.sketch-broadcast-viewers`) は「ライブ」のインジケータと同じ条件でしか
   * 置かれず、インジケータごと CSS が隠すので、ライブが終われば数も見えなくなる。
   * 数はこのページを含む。
   */
  #showViewers(viewers: number | null): void {
    const host = this.#root.querySelector<HTMLElement>(
      ".sketch-broadcast-viewers"
    );
    if (host === null) return;

    const view = viewerCountView(viewers, "viewer", pageLocale());
    const count = host.querySelector<HTMLElement>(
      ".sketch-broadcast-viewers-count"
    );
    host.hidden = view === null;
    if (view === null) {
      delete host.dataset.viewers;
      host.removeAttribute("title");
      host.removeAttribute("aria-label");
      if (count !== null) count.textContent = "";
      return;
    }
    host.dataset.viewers = String(viewers);
    host.title = view.label;
    host.setAttribute("aria-label", view.label);
    if (count !== null) count.textContent = view.text;
  }
}
