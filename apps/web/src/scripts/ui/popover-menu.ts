/**
 * メニューの開閉と見た目を 1 か所で持つ (ADR 0154)。
 *
 * サイトのメニューは 2 つの持ち主から作られる。JS が組み立てるもの (`DropdownMenu` —
 * ヘッダーのアカウント・作品ページの表示と共有・スタジオ) と、HTML に描いてあるもの
 * (帯の右端のメニュー `BarMenu.astro` — JS が無くても開く必要がある。ADR 0022 / 0099)。
 * どちらもパネルはブラウザの `popover` で、ここがその上に共通の振る舞いを載せる。
 *
 * **ブラウザに任せる**: top layer に出す、外側のクリックと Esc で閉じる、閉じたら開閉
 * ボタンへフォーカスを返す、JS が無くても開ける。
 *
 * **ここで持つ**:
 * - 十字のない枠 (`drawFrame`) と、開く動き。開閉ボタンの側 (右上) から線 → 面 → 文字の順に
 *   200ms で出す (`menuSchedule`、ADR 0154)
 * - 閉じる側は CSS (menu.css) が全体を 200ms (`--dur-menu`) で薄くする。ここは閉じ始めに
 *   動きを今の姿で止め (`hold`)、薄くし終える時刻に片付ける
 * - `aria-expanded` と押されたままの見た目 (`is-active`)、状態で変わる開閉ボタンの名前。
 *   `beforetoggle` で受けるので、開閉と同じ瞬間に変わる (`toggle` イベントは後から届く)
 * - 閉じ方のうちブラウザが持たないもの: 項目を押したとき、実行 iframe の上を押したとき
 *   (この文書にイベントが来ないので窓の `blur` で知る)、Tab で器の外へ出たとき
 * - 開いている間の Esc を器の外へ渡さない (下のダイアログや Monaco が受けない)。閉じるのは
 *   ブラウザ
 */

import { MENU_DURATION, menuSchedule } from "../../lib/ui/appear-schedule";
import { Appearance, visibleElements } from "./appear";
import { drawFrame } from "./frame";
import { prefersReducedMotion } from "./reduced-motion";

/** 動きで項目として数えるもの。群 (`menu-group`) は箱を作らないので、中の項目を直に数える。 */
const ITEM_SELECTOR =
  ".menu-item, .menu-heading, .menu-note, .menu-separator, .segmented-switch";

export interface MenuPopoverOptions {
  /**
   * パネルを開閉ボタンのすぐ下、右端をそろえて置く (`.menu-panel` — menu.css)。開くときと、
   * 開いたまま巻いた・幅が変わったときに、ボタンの位置を `--menu-top` / `--menu-right` で渡す
   * (top layer に出るので、器を基準に置けない)。帯の右端のメニューは CSS だけで置くので渡さない。
   */
  readonly anchored?: boolean;
  /** 開閉に合わせた開閉ボタンの名前 (アイコンだけのボタンは、名前が状態を言う)。 */
  readonly labelFor?: (open: boolean) => string;
}

export interface MenuPopover {
  readonly isOpen: boolean;
  /** 開閉ボタンの名前を今の開閉から付け直す。名前に状態を含む持ち主が呼ぶ。 */
  renderLabel(): void;
}

/**
 * `panel` (`popover` を持つ箱) と開閉ボタンに、メニューの振る舞いを付ける。
 *
 * `host` は開閉ボタンとパネルを包む器。Tab で器の外へ出たかどうかと、Esc を止める範囲を
 * これで決める。張るのは 1 つのメニューに 1 度だけ (中身を作り直しても積み上がらない)。
 */
export function bindMenuPopover(
  host: HTMLElement,
  panel: HTMLElement,
  toggle: HTMLButtonElement,
  options: MenuPopoverOptions = {}
): MenuPopover {
  const frame = drawFrame(panel, { bordered: true, crosses: false });
  const appearance = new Appearance({
    frame: frame.parts,
    items: () => visibleElements(panel.querySelectorAll(ITEM_SELECTOR)),
    schedule: menuSchedule,
  });
  // 中の押せない所 (注記・余白) を押してもフォーカスが器の中に留まるように、パネル自身が
  // フォーカスを受けられるようにする。Tab の順には入らない。
  if (!panel.hasAttribute("tabindex")) panel.tabIndex = -1;

  let open = panel.matches(":popover-open");
  /** 閉じたあと、止めておいた動きを片付けるタイマー。 */
  let cleanup = 0;

  const renderLabel = (): void => {
    if (options.labelFor === undefined) return;
    const label = options.labelFor(open);
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
  };

  const render = (): void => {
    // popovertarget のボタンは開閉を支援技術へ渡すが、属性には出さない。外から読めるよう
    // (`focusMenuOpener`・E2E・スタイル) に明示する。
    toggle.setAttribute("aria-expanded", String(open));
    // 開いている間は押されたままに見せる (アイコンなので文字で示せない)。
    toggle.classList.toggle("is-active", open);
    renderLabel();
  };

  panel.addEventListener("beforetoggle", (event) => {
    open = (event as ToggleEvent).newState === "open";
    render();
    if (open) {
      window.clearTimeout(cleanup);
      if (options.anchored === true) place();
      // 出す前に見えなくしておき、表示が組み上がってから動きを始める (`toggle`)。
      // 見えている項目を数えるには、パネルが表示されている必要がある。
      panel.dataset.menuOpening = "";
    } else if (prefersReducedMotion()) {
      appearance.stop();
    } else {
      // 開く途中で閉じても、その姿のまま薄くなる (待たせない — ADR 0064 追記「動き」)。
      appearance.hold();
      // 薄くし終えたら、止めておいた動きを片付ける (開き直していれば触らない)。
      // `transitionend` は、薄くなる途中で開閉を重ねると届かないことがあるので待たない。
      const fade =
        Number.parseFloat(
          getComputedStyle(panel).getPropertyValue("--dur-menu")
        ) || MENU_DURATION;
      window.clearTimeout(cleanup);
      cleanup = window.setTimeout(() => {
        if (!panel.matches(":popover-open")) appearance.stop();
      }, fade);
    }
  });

  panel.addEventListener("toggle", () => {
    if (!("menuOpening" in panel.dataset)) return;
    delete panel.dataset.menuOpening;
    if (!panel.matches(":popover-open")) return;
    // 表示されて幅が決まったので、左の端からはみ出さないよう置き直す。
    if (options.anchored === true) place();
    appearance.open();
  });

  // 項目を押したら閉じる。開いた先 (ダイアログ・ドロワー) にメニューが重なったまま残らない
  // ようにする。委譲で受けるので、後から足された項目にも効く。
  panel.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(".menu-item") !== null) {
      hide();
    }
  });

  // 実行 iframe の上を押したときは、この文書にイベントが来ない (light dismiss も効かない)。
  // フォーカスがこの窓から外れたことで閉じる。
  window.addEventListener("blur", hide);

  // Tab で器の外へ出たら閉じる (キーボードで使う人には「触る外側」が無い)。
  host.addEventListener("focusout", (event) => {
    if (!open) return;
    const next = event.relatedTarget;
    if (next instanceof Node && host.contains(next)) return;
    hide();
  });

  host.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open) return;
    // 閉じるのはブラウザ (既定の動作を止めない)。器の外の Esc の受け手には渡さない。
    event.stopPropagation();
  });

  function hide(): void {
    if (panel.matches(":popover-open")) panel.hidePopover();
  }

  /**
   * 開閉ボタンの下に、右端をそろえて置く。ボタンが左に寄っていて右端をそろえると左が画面から
   * はみ出すときは、左の端から半単位の所まで寄せる。パネルの幅は表示されてからしか分からない
   * ので、開く直前 (`beforetoggle`) と表示の直後 (`toggle`) の 2 度呼ぶ。
   *
   * 幅は置き場所の余地で変わる (縮めて折り返す) ので、いったん画面の右端に寄せて余地を
   * 広く取ってから測る。
   */
  function place(): void {
    const rect = toggle.getBoundingClientRect();
    const viewport = document.documentElement.clientWidth;
    panel.style.setProperty("--menu-top", `${rect.bottom}px`);
    panel.style.setProperty("--menu-right", "0px");
    const width = panel.offsetWidth;
    const gap =
      Number.parseFloat(getComputedStyle(panel).getPropertyValue("--unit")) /
        2 || 4;
    const right =
      width === 0
        ? viewport - rect.right
        : Math.min(viewport - rect.right, viewport - width - gap);
    panel.style.setProperty("--menu-right", `${Math.max(0, right)}px`);
  }

  if (options.anchored === true) {
    // 中の箱の巻きも拾う (capture)。
    const follow = (): void => {
      if (open) place();
    };
    window.addEventListener("scroll", follow, { passive: true, capture: true });
    window.addEventListener("resize", follow, { passive: true });
  }

  render();

  return {
    get isOpen() {
      return open;
    },
    renderLabel,
  };
}
