/**
 * 保存前の新規でテンプレートから変えている間だけ、タブを閉じる・URL を打ち替える・
 * 読み直すときにブラウザ標準の確認 (`beforeunload`) を出す (ADR 0113 決定 4)。
 *
 * どの離れ方なのかは区別できない (読み直しも含む) ので、下書きは消さずに残す。
 * 自前の出口 (確認を済ませた移動・ページの中のリンク) では出さない — 確認が二重になるうえ、
 * どちらも下書きは残る (何も付けない `/edit` や `?draft=` で戻れる)。
 *
 * 必要な間だけ登録する。登録したままだと、ページが bfcache に入れない。
 */

/** リンクを押してから、ページが離れ始めるまでを待つ長さ。 */
const PASS_WINDOW_MS = 1000;

/** 押されたリンクの様子 (判断を DOM から切り離してテストする)。 */
export interface LinkClick {
  /** 修飾キー無しの左クリックか。 */
  readonly plain: boolean;
  /** 他の処理がクリックを止めたか (自前の出口は止めてから自分で移る)。 */
  readonly defaultPrevented: boolean;
  readonly href: string;
  /** `target` 属性。無ければ空。 */
  readonly target: string;
  readonly download: boolean;
}

/**
 * そのクリックで、このタブがサイトの中の別のページへ移るか。
 *
 * 新しいタブで開く・保存させる・同じページの中の印へ飛ぶものはページが残るので含めない。
 */
export function leavesForSitePage(click: LinkClick, current: URL): boolean {
  if (!click.plain || click.defaultPrevented || click.download) return false;
  if (click.target !== "" && click.target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(click.href, current);
  } catch {
    return false;
  }
  if (url.origin !== current.origin) return false;
  const samePage =
    url.pathname === current.pathname && url.search === current.search;
  return !(samePage && url.hash !== "");
}

export class LeaveGuard {
  readonly #target: Window;
  #armed = false;
  /** 自前の出口で離れている最中。確認を出さない。 */
  #passing = false;
  #passTimer: ReturnType<typeof setTimeout> | null = null;

  readonly #onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (this.#passing) return;
    event.preventDefault();
    // 古いブラウザは returnValue が空でないことを見る。
    event.returnValue = "";
  };

  constructor(target: Window = window) {
    this.#target = target;
    // 既定の動作を止める処理の後で見る (泡立ちの最後の document で受ける)。
    target.document.addEventListener("click", (event) => {
      if (!this.#armed) return;
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const click: LinkClick = {
        plain:
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey,
        defaultPrevented: event.defaultPrevented,
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute("download"),
      };
      if (leavesForSitePage(click, new URL(target.location.href))) {
        this.#pass(PASS_WINDOW_MS);
      }
    });
  }

  /** 確認を出すかどうか。保存前の新規でテンプレートから変えている間だけ true。 */
  set(armed: boolean): void {
    if (armed === this.#armed) return;
    this.#armed = armed;
    if (armed) {
      this.#target.addEventListener("beforeunload", this.#onBeforeUnload);
    } else {
      this.#target.removeEventListener("beforeunload", this.#onBeforeUnload);
    }
  }

  /** 自前の出口で確かめた後の移動。この後の離脱では確認を出さない。 */
  allowLeave(): void {
    this.#pass(null);
  }

  #pass(windowMs: number | null): void {
    this.#passing = true;
    if (this.#passTimer !== null) clearTimeout(this.#passTimer);
    this.#passTimer =
      windowMs === null
        ? null
        : setTimeout(() => {
            // 離れなかった (新しいタブで開かれた・応答が移動しなかった)。確認を戻す。
            this.#passing = false;
            this.#passTimer = null;
          }, windowMs);
  }
}
