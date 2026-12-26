/**
 * 画面を最大化する (#87 の段階 1)。
 *
 * エディタは書く場所であると同時に**作品を見せる場所**でもある。ブラウザの
 * タブ・アドレスバー・OS のメニューバーが消えるだけで、同じスケッチが見え方として
 * 別物になるので、そのボタンを 1 つ置く。
 *
 * 広げるのは**本体の文書ごと** (`documentElement`)。実行 iframe だけを全画面に
 * すると、その間はエディタも操作列も触れなくなる。文書ごとなら中の並びは
 * 変わらず、スケッチが広がった分だけ大きく描かれる (`#stage` は `inset: 0`)。
 * iframe 側へ `allow="fullscreen"` を委譲する必要も無い — 子は一緒に広がるだけで、
 * 自分から全画面を要求しはしない。
 *
 * **使えない環境ではボタンを作らない。** iOS Safari は要素の全画面表示に対応せず
 * (`document.fullscreenEnabled` が false)、押しても何も起きないボタンが残る。
 * 押せない理由を説明できない操作は、置かない方が短い。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "./page-locale";
import { showToast } from "./toast";
import {
  addToolbarButtonText,
  makeToolbarButton,
  setToolbarButtonIcon,
  setToolbarButtonLabel,
} from "./toolbar-button";

const t = sketchMessages(pageLocale());

/**
 * 作品ページでの名前 (#1266 / ADR 1266)。見る人の画面は、誰も作らなくてもある既定のステージ
 * (ADR 0119 決定 4) なので、そこへ映す操作として名乗る。
 */
export const THIS_SCREEN = t.thisScreen;

/** `THIS_SCREEN` を頭に置いた名前。何が起きるかは後ろの括弧で補う。 */
export const THIS_SCREEN_LABEL = t.thisScreenNote;

export interface FullscreenButtonOptions {
  /** 入る側の名前。省くと「全画面表示」。 */
  readonly label?: string;
  /**
   * 広い幅でアイコンに添える文字。`label` の頭と同じ語にする (`makeToolbarButton` の `text`)。
   * 全画面の間は外し、出るボタンをアイコンだけにする (作品の上を静かに保つ)。
   */
  readonly text?: string;
}

/**
 * 全画面ボタンを置く。使えない環境では何も置かず null を返す。
 *
 * 今どちらの状態かは**この関数が覚えない**。`document.fullscreenElement` が正本で、
 * Escape キーやブラウザの UI からも解除されるため、自前の真偽値を持つと実態から
 * ずれる。`fullscreenchange` を聞いて、そのつど DOM から引き直す。
 *
 * **`is-active` は付けない。** あれは「このパネルを今開いている」目印 (設定
 * ドロワー・メニュー) で、押している間だけ何かが画面に居座っていることを示す。
 * 全画面はパネルではなく、広がったこと自体が画面全体で見えている — その上さらに
 * 白い背景を乗せると、いちばん静かにしたい場面で操作列がいちばん目立つ。
 * **押すと何が起きるか**はアイコン (内向きの四隅) とラベル (「全画面表示を終わる」) が
 * 既に言っている。
 */
export function mountFullscreenButton(
  host: HTMLElement,
  { label = t.fullscreen, text }: FullscreenButtonOptions = {}
): HTMLButtonElement | null {
  if (!document.fullscreenEnabled) return null;

  const button = makeToolbarButton({
    id: "fullscreen",
    icon: "fullscreen",
    label,
    onClick: () => void toggleFullscreen(),
  });

  const render = (): void => {
    const on = document.fullscreenElement !== null;
    setToolbarButtonIcon(button, on ? "exitFullscreen" : "fullscreen");
    setToolbarButtonLabel(button, on ? t.exitFullscreen : label);
    if (text !== undefined) {
      button.querySelector(".toolbar-btn-text")?.remove();
      if (!on) addToolbarButtonText(button, text);
    }
    // 今どちらかは意匠ではなく構造で読めるようにする (E2E は四隅の向きではなく
    // こちらを見る — project-bar の `data-running` と同じ流儀)。
    button.dataset.fullscreen = String(on);
  };

  document.addEventListener("fullscreenchange", render);
  render();
  host.appendChild(button);
  return button;
}

/**
 * 全画面の出入り。
 *
 * 断られたことは**もう終わった出来事**なのでトーストで言う (#41 の 5)。もう一度
 * 押せば済むもので、直すまで続く条件ではない。
 */
export async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement === null) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch {
    showToast(t.fullscreenFailed, "error");
  }
}
