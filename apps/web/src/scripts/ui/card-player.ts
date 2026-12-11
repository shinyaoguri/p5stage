/**
 * 一覧のカードを 1 枚だけ動かす (UI 刷新 U-3 / ADR 0040)。
 *
 * カードは普段は静止画 (サムネイル)。**マウスを乗せた 1 枚だけ**を、作品ページと同じ
 * 別オリジンの実行 iframe (`PreviewHost` — 要件 5.1 / ADR 0007) で実際に動かす。
 * マウスの無い画面 (スマホ) では、画面の中央に来たカードを動かす。
 *
 * 守ること (#163 の決めたこと 1):
 *
 * - **同時に動かすのはページ全体で常に 1 枚。** 次のカードを動かす前に前の iframe を
 *   捨てる。1 ページで持てる WebGL の描画領域には上限があり、他人のコードを N 本
 *   同時に走らせる CPU も、iframe 1 枚ごとの取得 (Workers のリクエスト数の上限) も重い
 * - **外れたら・画面外に出たら止める。** 止めるときは iframe ごと捨てる (裏で走らせ
 *   続けない)
 * - **動きを減らす設定 (`prefers-reduced-motion`) では動かさない**
 * - **音は出さない。** iframe に `autoplay` を委譲しない (カメラ・マイクも)
 * - 乗せてすぐには動かさない。一覧の上をマウスが横切るたびに iframe を作らないよう、
 *   少し留まってから動かす
 *
 * 静止画は iframe の下に残し、**スケッチが画面に出た (`rendered`) ところで**上に
 * 重ねて見せる。読み込みの間に黒い枠を見せない。取得や実行に失敗しても静止画が
 * 残るだけで、カードのリンクは変わらず働く (iframe はマウスを受けない)。
 */

import {
  assetUrlsForFiles,
  parseSketchFiles,
  parseThumbnailLayout,
} from "@p5stage/shared";

import { playbackFrame } from "../../lib/sketches/card-playback";
import { PreviewHost } from "../preview-host";
import { revisionUrl } from "../sketch/live-client";
import { prefersReducedMotion } from "./reduced-motion";

/** 動かせる一覧の器。実行環境と配信のオリジンを `data-` で持つ (SketchGrid.astro)。 */
export const CARD_PLAYER_SELECTOR = "[data-card-player]";
/** 動かせるカード。中身の在りかを `data-play-*` で持つ。 */
const CARD_SELECTOR = "[data-play-sketch]";
/** iframe を重ねるサムネイルの枠。 */
const BOX_SELECTOR = "[data-play-box]";

/** マウスを乗せてから動かし始めるまで。横切っただけのカードは動かさない。 */
const HOVER_DELAY_MS = 350;
/** 画面の中央に来てから動かし始めるまで (マウスの無い画面)。スクロールの途中は動かさない。 */
const CENTER_DELAY_MS = 600;
/** 「画面の中央」とみなす帯。上下からこれだけ内側の帯にかかったカードを動かす。 */
const CENTER_BAND_MARGIN = "-40% 0px -40% 0px";

/**
 * カードの状態。`data-play` としてカードに書く (CSS と E2E が読む)。
 *
 * - `loading` … iframe を置いて、スケッチが画面に出るのを待っている
 * - `playing` … スケッチが動いている (静止画の上に iframe が見えている)
 *
 * 属性が無ければ静止画のまま。
 */
export type CardPlayState = "loading" | "playing";

interface Active {
  readonly card: HTMLElement;
  readonly stage: HTMLElement;
  readonly host: PreviewHost;
  readonly abort: AbortController;
  readonly visibility: IntersectionObserver | null;
}

class CardPlayer {
  #pending: { card: HTMLElement; timer: number } | null = null;
  #active: Active | null = null;

  /** そのカードを、少し待ってから動かす。他のカードの予約は取り消す。 */
  request(card: HTMLElement, delayMs: number): void {
    if (this.#active?.card === card || this.#pending?.card === card) return;
    this.#cancelPending();
    const timer = window.setTimeout(() => {
      this.#pending = null;
      this.#play(card);
    }, delayMs);
    this.#pending = { card, timer };
  }

  /** そのカードの予約を取り消し、動いていれば止める。 */
  release(card: HTMLElement): void {
    if (this.#pending?.card === card) this.#cancelPending();
    if (this.#active?.card === card) this.#stop();
  }

  #cancelPending(): void {
    if (this.#pending === null) return;
    window.clearTimeout(this.#pending.timer);
    this.#pending = null;
  }

  #play(card: HTMLElement): void {
    // 設定は開いている間にも変えられるので、動かす直前に見る。
    if (prefersReducedMotion()) return;
    const root = card.closest<HTMLElement>(CARD_PLAYER_SELECTOR);
    const box = card.querySelector<HTMLElement>(BOX_SELECTOR);
    // 作品ごとの実行オリジン (#628) があればそちら。無ければ一覧の共有の実行オリジン。
    const previewOrigin =
      card.dataset.playOrigin ?? root?.dataset.previewOrigin;
    const { playSketch: sketchId, playRevision: revision } = card.dataset;
    if (!previewOrigin || box === null || !sketchId || !revision) return;

    this.#stop();

    // 撮ったときの見え方で iframe を作り、静止画と同じ範囲が枠に来るよう縮める。
    const rect = box.getBoundingClientRect();
    const frame = playbackFrame(
      { width: rect.width, height: rect.height },
      parseThumbnailLayout(card.dataset.playLayout)
    );
    const stage = document.createElement("div");
    stage.className = "card-stage";
    // 飾りとして置く。フォーカスも読み上げも受けない (リンクはカード全体)。
    stage.inert = true;
    stage.setAttribute("aria-hidden", "true");
    stage.style.width = `${frame.width}px`;
    stage.style.height = `${frame.height}px`;
    stage.style.transform = `translate(${frame.x}px, ${frame.y}px) scale(${frame.scale})`;
    box.appendChild(stage);
    card.dataset.play = "loading" satisfies CardPlayState;

    const abort = new AbortController();
    // ランナーとのハンドシェイクと中身の取得を並べて走らせる。中身が先に届いても、
    // `run` はつながるまで預かってもらえる。
    const host: PreviewHost = new PreviewHost(stage, {
      previewOrigin,
      // 音もカメラも委譲しない (このファイルの冒頭)。
      allow: "",
      onRendered: () => {
        if (this.#active?.host === host) {
          card.dataset.play = "playing" satisfies CardPlayState;
        }
      },
    });

    // 画面の外に出たら止める (スクロールでカードがマウスの下から去った場合など)。
    const visibility =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            if (entries.some((entry) => !entry.isIntersecting)) {
              this.release(card);
            }
          });
    visibility?.observe(card);

    this.#active = { card, stage, host, abort, visibility };

    void this.#load(sketchId, revision, abort.signal).then((files) => {
      if (abort.signal.aborted) return;
      // 取れなかった。静止画のまま戻す。
      if (files === null) {
        this.release(card);
        return;
      }
      host.run(
        files,
        assetUrlsForFiles(files, root?.dataset.assetsOrigin || null)
      );
    });
  }

  /** 版の中身を取る。取れなければ null。 */
  async #load(sketchId: string, revision: string, signal: AbortSignal) {
    try {
      const response = await fetch(revisionUrl(sketchId, revision), {
        signal,
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { files?: unknown };
      return parseSketchFiles(body.files);
    } catch {
      return null;
    }
  }

  #stop(): void {
    const active = this.#active;
    if (active === null) return;
    this.#active = null;
    active.abort.abort();
    active.visibility?.disconnect();
    active.host.dispose();
    active.stage.remove();
    delete active.card.dataset.play;
  }
}

/**
 * 一覧の器ごとに、動かすきっかけを監視し始める。動かす役 (`CardPlayer`) はページに 1 つ。
 */
export function startCardPlayer(roots: Iterable<HTMLElement>): void {
  // 動きを減らす設定では、きっかけを監視するところから始めない。
  if (prefersReducedMotion()) return;
  const player = new CardPlayer();
  const touch = window.matchMedia("(hover: none)").matches;

  for (const root of roots) {
    if (!root.dataset.previewOrigin) continue;
    if (touch) watchCenter(root, player);
    else watchHover(root, player);
  }
}

/**
 * マウスを乗せたカードを動かす。後から足されたカード (無限スクロール) にも効くよう、
 * 器でイベントを受ける。
 */
function watchHover(root: HTMLElement, player: CardPlayer): void {
  const cardOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element
      ? target.closest<HTMLElement>(CARD_SELECTOR)
      : null;

  root.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    const card = cardOf(event.target);
    if (card !== null) player.request(card, HOVER_DELAY_MS);
  });
  root.addEventListener("pointerout", (event) => {
    if (event.pointerType !== "mouse") return;
    const card = cardOf(event.target);
    // カードの中の要素どうしを渡っただけなら、まだ乗っている。
    if (card === null || card.contains(event.relatedTarget as Node | null)) {
      return;
    }
    player.release(card);
  });
}

/** 画面の中央の帯にかかったカードを動かす (マウスの無い画面)。 */
function watchCenter(root: HTMLElement, player: CardPlayer): void {
  if (typeof IntersectionObserver === "undefined") return;

  const band = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        if (entry.isIntersecting) player.request(card, CENTER_DELAY_MS);
        else player.release(card);
      }
    },
    { rootMargin: CENTER_BAND_MARGIN }
  );
  const observeAll = (scope: Element): void => {
    for (const card of scope.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      band.observe(card);
    }
  };
  observeAll(root);
  // 無限スクロールが足したカードも見る。
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) {
          if (node.matches(CARD_SELECTOR)) band.observe(node as HTMLElement);
          observeAll(node);
        }
      }
    }
  }).observe(root, { childList: true, subtree: true });
}
