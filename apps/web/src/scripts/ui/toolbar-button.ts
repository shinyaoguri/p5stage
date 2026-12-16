/**
 * 右上の操作列に並べるアイコンボタン (#41 の 2)。
 *
 * 移植元は canvastage の `ICONS` / `makeToolbarButton()` (`src/main.ts`)。
 * スケッチの上に重なる UI なので、操作系は枠付きのテキストではなく**薄いアイコン**に
 * して、下のスケッチをできるだけ隠さない。
 *
 * **アイコンだけのボタンは名前を持たない。** 支援技術には「ボタン」としか読まれず、
 * マウスでも何のボタンか分からない。`title` (ホバー) と `aria-label` (支援技術) の
 * 両方を必ず与え、SVG 自体は `aria-hidden` で読み上げから外す。ここを組み立てで
 * 強制するために、素の `<button>` を各パネルが作るのをやめてこの関数へ寄せる。
 */

import "../../styles/toolbar-button.css";

/**
 * アイコン。
 *
 * 24×24 の viewBox に線で描く Feather 風 (canvastage と同じ流儀)。実際の描画は
 * 16px なので、細部を足しても潰れる。`currentColor` で描き、色は CSS が決める。
 * GitHub のマークだけは公式の塗り潰しなので 16×16 / `fill`。
 */
export const ICONS = {
  cloudCheck: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="M6 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-1A4.5 4.5 0 0 1 19 18h-1"/><path d="m9 16 2 2 4-5"/></svg>`,
  cloudUpload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><path d="M6 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-1A4.5 4.5 0 0 1 19 18h-1"/><path d="M12 20v-8m-3 3 3-3 3 3"/></svg>`,
  panelOpen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="4" width="18" height="16"/><path d="M15 4v16"/><path d="m10 9-3 3 3 3"/></svg>`,
  panelClose: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="4" width="18" height="16"/><path d="M15 4v16"/><path d="m8 9 3 3-3 3"/></svg>`,
  /** 保存。 */
  save: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
    <polyline points="17 21 17 13 7 13 7 21"/>
    <polyline points="7 3 7 8 15 8"/>
  </svg>`,
  /** ファイル (新しく始める・開く)。 */
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>
  </svg>`,
  /** 新しいスケッチ。 */
  newSketch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
    <polyline points="14 2 14 8 20 8"/>
    <line x1="12" y1="18" x2="12" y2="12"/>
    <line x1="9" y1="15" x2="15" y2="15"/>
  </svg>`,
  /** 外から取り込む。 */
  import: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="7 10 12 15 17 10"/>
    <line x1="12" y1="15" x2="12" y2="3"/>
  </svg>`,
  /** 公開範囲 (目)。 */
  visibility: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>`,
  /** 設定。 */
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="3"/>
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
  </svg>`,
  /** 全画面表示にする (外を向いた四隅)。 */
  fullscreen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
  </svg>`,
  /** 全画面表示を終わる (内を向いた四隅)。 */
  exitFullscreen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>
  </svg>`,
  /** GitHub のマーク (公式の形なので塗り潰し)。 */
  github: `<svg viewBox="0 0 16 16" fill="currentColor" stroke="none">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
  </svg>`,
  /** 実行 (塗り潰しの三角。線で描くと 12px では潰れる)。 */
  play: `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <polygon points="6,3 20,12 6,21"/>
  </svg>`,
  /** 停止。 */
  stop: `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <rect x="5" y="5" width="14" height="14" rx="2"/>
  </svg>`,
  /** ログアウト (外へ出る矢印)。 */
  logout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
    <polyline points="16 17 21 12 16 7"/>
    <line x1="21" y1="12" x2="9" y2="12"/>
  </svg>`,
  /** 人 (アバターが読めないときの代わり)。 */
  person: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
    <circle cx="12" cy="7" r="4"/>
  </svg>`,
  /** 外のページを開く (作品ページ)。 */
  externalLink: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
    <polyline points="15 3 21 3 21 9"/>
    <line x1="10" y1="14" x2="21" y2="3"/>
  </svg>`,
  /** 直すまで続く条件 (#41 の 6)。 */
  alert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
    <line x1="12" y1="9" x2="12" y2="13"/>
    <line x1="12" y1="17" x2="12.01" y2="17"/>
  </svg>`,
  /**
   * アセット (Phase 3-4)。
   *
   * アイコンは画像の形だが、指すのは画像だけではない (音声・3D モデル・データ・
   * フォント)。
   * それでも額縁のアイコンにするのは、**いちばん多く持ち込まれるのが画像**で、
   * 一覧に並ぶのもその見本だから。
   */
  image: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
    <circle cx="8.5" cy="8.5" r="1.5"/>
    <polyline points="21 15 16 10 5 21"/>
  </svg>`,
  /** 編集モード (ADR 0031)。山括弧 = 「コードを書く」。操作モードの `pointer` と対で並ぶ。 */
  code: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="16 18 22 12 16 6"/>
    <polyline points="8 6 2 12 8 18"/>
  </svg>`,
  /** 操作モード (ADR 0031)。マウスの矢印 = 「スケッチを触る」。 */
  pointer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/>
    <path d="M13 13l6 6"/>
  </svg>`,
  /**
   * 分割表示 (ADR 0032 / #312)。縦の仕切りの入った枠 = 「エディタとスケッチを分けて
   * 並べる」。狭い画面では上下に積むが、アイコンは左右の形 1 つで通す。
   */
  split: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="2" ry="2"/>
    <line x1="12" y1="4" x2="12" y2="20"/>
  </svg>`,
  /** タグ (Phase 5)。荷札。 */
  tag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
    <line x1="7" y1="7" x2="7.01" y2="7"/>
  </svg>`,
  /** 情報 (#712 / ADR 0110 決定 3)。丸に i。 */
  info: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M12 11v5M12 8v.01"/>
  </svg>`,
  /** 履歴 (#712)。左回りの矢印と時計の針。 */
  history: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
    <path d="M3 3v5h5M12 7v5l3.5 2"/>
  </svg>`,
  /** 共有 (#711 / ADR 0110)。3 点を結ぶ線。 */
  share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="18" cy="5" r="3"/>
    <circle cx="6" cy="12" r="3"/>
    <circle cx="18" cy="19" r="3"/>
    <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>
  </svg>`,
  /** 限定公開 (#711)。「共有」のアイコンに小さく添える鍵。 */
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="11" width="16" height="10"/>
    <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
  </svg>`,
  /** 派生 (#711)。2 つに分かれる枝。 */
  fork: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="6" cy="5" r="2.5"/>
    <circle cx="18" cy="5" r="2.5"/>
    <circle cx="12" cy="19" r="2.5"/>
    <path d="M6 7.5V9a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7.5M12 12v4.5"/>
  </svg>`,
  /** URL (リンク)。鎖の 2 つの輪。 */
  link: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
  </svg>`,
  /** ライブ中 (#205)。電波 = 「いま開いている作品が外から見えている」。 */
  broadcast: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="2"/>
    <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>
  </svg>`,
  /** 作業中だけの画像 (#919)。カメラ = 「いまの画面を撮って見せている」。 */
  camera: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 7h4l2-3h6l2 3h4v13H3z"/>
    <circle cx="12" cy="13" r="4"/>
  </svg>`,
  /** 作業中だけの画像を止めている (#919)。斜線の入ったカメラ。 */
  cameraOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 7h4l2-3h6l2 3h4v13H3z"/>
    <circle cx="12" cy="13" r="4"/>
    <path d="M2 2l20 20"/>
  </svg>`,
  /** ライブのリアクションの受け付け (#206)。笑顔 = 「閲覧者の反応を受け取る」。 */
  reaction: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="10"/>
    <path d="M8 14s1.5 2 4 2 4-2 4-2"/>
    <line x1="9" y1="9" x2="9.01" y2="9"/>
    <line x1="15" y1="9" x2="15.01" y2="9"/>
  </svg>`,
  /** いいね (#201)。作品ページの「♡ いいね」と同じマーク。 */
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6h18" />
    <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>`,
  heart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
  </svg>`,
  /**
   * スタジオ (#207 / #282)。アカウントメニューの「スタジオ」。作品が並ぶ升目 =
   * 「持ち寄った作品を並べる場所」。授業に限らない場なので、学校を思わせる形は使わない。
   */
  studio: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="7" height="7"/>
    <rect x="14" y="3" width="7" height="7"/>
    <rect x="14" y="14" width="7" height="7"/>
    <rect x="3" y="14" width="7" height="7"/>
  </svg>`,
  /** 表示 (狭い幅で、コード・分ける・全画面をまとめたメニュー — ADR 0110 決定 5)。窓と欄。 */
  view: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="2"/>
    <line x1="3" y1="9" x2="21" y2="9"/>
    <line x1="10" y1="9" x2="10" y2="20"/>
  </svg>`,
  /** 明暗 (#482 / ADR 0070) の「端末に従う」。半分だけ塗った円 = 明暗のどちらにもなる。 */
  schemeSystem: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>
  </svg>`,
  /** 明暗の「ライト」。太陽。 */
  schemeLight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="4"/>
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>
  </svg>`,
  /** 明暗の「ダーク」。月。 */
  schemeDark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
  </svg>`,
} as const;

export type IconName = keyof typeof ICONS;

export interface ToolbarButtonOptions {
  /**
   * 何のボタンか。`title` と `aria-label` の両方になる。**省略できない**。
   *
   * ここに入れるのは**押すと何が起きるか**だけ。「今どうなっているか」は入れない —
   * 状態はアイコン自身が色とドットで示し (#41 の 6)、読み上げには
   * `aria-describedby` で別に渡す。名前に混ぜると `保存 (保存しました (8/14 18:03))`
   * のような入れ子になり、ホバーするたび読まされる。
   */
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
  readonly onClick?: () => void;
  /**
   * 広い幅 (1000px 以上) でアイコンに添える短い文字 (ADR 0110 決定 5)。狭い幅では出ない。
   * 名前 (`label`) の頭と同じ語にする — 見えている文字が名前に含まれていないと、声で
   * 操作する人が見えている語で呼べない。
   */
  readonly text?: string;
}

/** 操作列のアイコンボタンを作る。 */
export function makeToolbarButton(
  options: ToolbarButtonOptions
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolbar-btn";
  if (options.id !== undefined) button.id = options.id;
  setToolbarButtonIcon(button, options.icon);
  setToolbarButtonLabel(button, options.label);
  if (options.text !== undefined) addToolbarButtonText(button, options.text);
  if (options.onClick !== undefined) {
    button.addEventListener("click", options.onClick);
  }
  return button;
}

/**
 * 広い幅でだけ見せる文字をボタンに添える (ADR 0110 決定 5)。出し入れは
 * styles/toolbar-button.css の `.toolbar-btn-text`。名前は `aria-label` が持つので、
 * 文字は読み上げから外す。
 */
export function addToolbarButtonText(
  button: ToolbarElement,
  text: string
): void {
  const span = document.createElement("span");
  span.className = "toolbar-btn-text";
  span.setAttribute("aria-hidden", "true");
  span.textContent = text;
  button.appendChild(span);
}

export interface ToolbarLinkOptions {
  /** どこへ行くか。`title` と `aria-label` の両方になる。**省略できない**。 */
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
}

/**
 * 操作列のアイコンリンクを作る。
 *
 * 行き先 (作品ページ・Gist) は**文字で名乗らせない**。操作列は他がすべてアイコン
 * なので、そこだけ文字が並ぶと列が途切れて見える。押す先が外部のページであることは
 * アイコンで示し、名前はホバーと読み上げが持つ。
 *
 * ボタンと同じ見た目 (`.toolbar-btn`) に乗せるが、**リンクはリンクのまま**にする —
 * 別のタブで開く・URL をコピーするといった、リンクにしかできない操作が要る。
 */
export function makeToolbarLink(
  options: ToolbarLinkOptions
): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = "toolbar-btn";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (options.id !== undefined) link.id = options.id;
  setToolbarButtonIcon(link, options.icon);
  setToolbarButtonLabel(link, options.label);
  return link;
}

/** 操作列に並ぶもの (アイコンボタンとアイコンリンク)。 */
type ToolbarElement = HTMLButtonElement | HTMLAnchorElement;

/**
 * ボタンの名前を差し替える。
 *
 * `title` と `aria-label` は必ず一緒に動かす。片方だけ変えると、見えている説明と
 * 読み上げが食い違う。
 */
export function setToolbarButtonLabel(
  button: ToolbarElement,
  label: string
): void {
  button.title = label;
  button.setAttribute("aria-label", label);
}

/**
 * ボタンのアイコンを差し替える。名前は `aria-label` が持つので SVG は読み上げから
 * 外す。
 *
 * 差し替えるのはアイコンの槽 (SVG か、アカウントのアバターの画像) だけで、ボタンが持つ
 * ほかの子 (広い幅の文字・鍵の印) は残す。
 */
export function setToolbarButtonIcon(
  button: ToolbarElement,
  icon: IconName
): void {
  const template = document.createElement("template");
  template.innerHTML = ICONS[icon].trim();
  const svg = template.content.firstElementChild;
  if (svg === null) return;
  svg.setAttribute("aria-hidden", "true");
  const current = button.querySelector(":scope > :is(svg, img)");
  if (current === null) button.insertBefore(svg, button.firstChild);
  else button.replaceChild(svg, current);
}
