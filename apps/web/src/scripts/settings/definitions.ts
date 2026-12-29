/**
 * エディタ設定の宣言 (要件 3.1 の透過エディタを使う人が調整するところ)。
 *
 * **既定値・検証・UI・型をすべてこの 1 つのテーブルから導く。**
 * 移植元 canvastage は zod スキーマ (既定値と範囲) と `SETTING_GROUPS` (ラベルと
 * ウィジェット) に同じ知識が二重に書かれており、片方だけ直すと範囲と UI がずれる。
 * ここでは項目を 1 度だけ書き、`EditorSettings` 型もここから生成する。
 *
 * zod は使っていない。ここで要るのは「壊れた保存値を既定へ倒す」ことだけで、
 * それは宣言テーブルから直接書ける (settings.ts の `sanitizeSettings`)。
 * スキーマを別に持つと、上の二重管理が形を変えて戻ってくる。
 * (Phase 3 の assets.json のような外部データの検証は別問題で、zod の出番はそちら)
 */

import {
  DEFAULT_TRANSITION_ID,
  DEFAULT_TRANSITION_MS,
  MAX_TRANSITION_MS,
  MIN_TRANSITION_MS,
  TRANSITION_OPTIONS,
  type Localized,
} from "@p5stage/shared";

import { DEFAULT_THEME_NAME, THEME_OPTIONS } from "../editor/themes";
import type { Visibility } from "../../lib/sketches/sketch";

/** 選択肢 1 つ分。 */
export interface SettingOption {
  readonly value: string;
  readonly label: Localized;
  /**
   * 見出し (`<optgroup>` の label)。続けて並ぶ同じ見出しの選択肢を 1 つにまとめる。
   * 無ければ見出しの外に並ぶ。
   */
  readonly group?: Localized;
}

/** 数値。UI ではスライダーになる。 */
export interface NumberSettingDef {
  readonly kind: "number";
  readonly label: Localized;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
  /** 表示に添える単位 (px など)。値の意味が読み取れないときだけ付ける。 */
  readonly unit?: string;
}

/** 真偽値。UI ではチェックボックスになる。 */
export interface BooleanSettingDef {
  readonly kind: "boolean";
  readonly label: Localized;
  readonly default: boolean;
}

/** 決まった選択肢。UI では `<select>` になる。 */
export interface EnumSettingDef {
  readonly kind: "enum";
  readonly label: Localized;
  readonly options: readonly SettingOption[];
  readonly default: string;
}

/** `#rrggbb` の色。UI ではカラーピッカーになる。 */
export interface ColorSettingDef {
  readonly kind: "color";
  readonly label: Localized;
  readonly default: string;
}

/** 自由入力の文字列。UI ではテキスト欄になる。 */
export interface TextSettingDef {
  readonly kind: "text";
  readonly label: Localized;
  readonly default: string;
  readonly placeholder?: string;
}

export type SettingDef =
  | NumberSettingDef
  | BooleanSettingDef
  | EnumSettingDef
  | ColorSettingDef
  | TextSettingDef;

/**
 * 既定のフォント。**自分のオリジンから配る** M PLUS 1 Code (BaseLayout.astro が読む)。
 *
 * 書体の選定と、Google Fonts ではなく npm パッケージ同梱の woff2 を自分で配る判断は
 * ADR 0048。フォント名は自由入力なので、端末に入れてあるフォントは今でも指定できる。
 *
 * **この値を変えるときは `settings.ts` の `LEGACY_FONT_FAMILIES` に前の値を積む。**
 * 触っていない人の設定を新しい既定へ引き継ぐための表になっている。
 */
export const DEFAULT_FONT_FAMILY =
  '"M PLUS 1 Code Variable", ui-monospace, SFMono-Regular, Menlo, monospace';

/**
 * 保存するときの公開範囲 (#87 の段階 5)。
 *
 * **エディタは見せながら書く場所**なので、保存のたびに尋ねるダイアログを出さない。
 * 代わりにここで 1 度決めて、保存ボタンはその通りに作る。決めるのは**新しく作る作品**に
 * ついてだけで、既にある作品には遡らない (既にある作品は帯の「共有」から変える — #165)。
 *
 * 限定公開は secret gist であって private ではない (要件 3.4)。選択肢の文言で
 * そのことを言う — ここが唯一その説明の出る場所になる。
 */
const VISIBILITY_OPTIONS = [
  {
    value: "public",
    label: {
      en: "Public (listed for everyone)",
      ja: "公開 (ギャラリーに載る)",
    },
  },
  {
    value: "unlisted",
    label: {
      en: "Unlisted (anyone with the URL)",
      ja: "限定公開 (URL を知る人は見られる)",
    },
  },
] as const satisfies readonly { value: Visibility; label: Localized }[];

export const SETTING_DEFS = {
  editorTheme: {
    kind: "enum",
    label: { en: "Code colors", ja: "コードの配色" },
    options: THEME_OPTIONS,
    default: DEFAULT_THEME_NAME,
  },

  fontFamily: {
    kind: "text",
    label: { en: "Font", ja: "書体" },
    default: DEFAULT_FONT_FAMILY,
    placeholder: "'Source Code Pro', monospace",
  },
  fontSize: {
    kind: "number",
    label: { en: "Font size", ja: "文字サイズ" },
    min: 10,
    max: 48,
    step: 1,
    default: 14,
    unit: "px",
  },
  fontWeight: {
    kind: "number",
    label: { en: "Font weight", ja: "文字の太さ" },
    min: 100,
    max: 900,
    step: 100,
    default: 400,
  },
  lineHeight: {
    kind: "number",
    label: { en: "Line height", ja: "行の高さ" },
    min: 1,
    max: 2,
    step: 0.1,
    default: 1.5,
  },

  letterSpacing: {
    kind: "number",
    label: { en: "Letter spacing", ja: "文字の間隔" },
    min: -1,
    max: 4,
    step: 0.5,
    default: 0,
    unit: "px",
  },
  fontLigatures: {
    kind: "boolean",
    label: {
      en: "Ligatures (for fonts that have them)",
      ja: "合字 (書体が持つとき)",
    },
    default: false,
  },
  /*
   * 前の設定の `textOpacity` とは別の名前にする。同じ名前だと、使わなくなった保存値が
   * 触っていない人に効き始める。
   */
  codeOpacity: {
    kind: "number",
    label: { en: "Text strength", ja: "文字の濃さ" },
    min: 0.3,
    max: 1,
    step: 0.05,
    default: 1,
  },
  lineNumbers: {
    kind: "enum",
    label: { en: "Line numbers", ja: "行番号" },
    options: [
      { value: "on", label: { en: "All", ja: "すべて" } },
      {
        value: "relative",
        label: { en: "Relative to the cursor", ja: "カーソルからの行数" },
      },
      { value: "interval", label: { en: "Every 10 lines", ja: "10 行ごと" } },
      { value: "off", label: { en: "None", ja: "なし" } },
    ],
    default: "on",
  },
  lineNumberOpacity: {
    kind: "number",
    label: { en: "Line number strength", ja: "行番号の濃さ" },
    min: 0.1,
    max: 1,
    step: 0.05,
    default: 1,
  },

  /*
   * 重ねた文字の色を、下に見えている作品の明るさに合わせる (ADR 1276)。切ると配色の色の
   * まま重ね、作品の明るさも読まない。
   */
  adaptTextColor: {
    kind: "boolean",
    label: {
      en: "Match text color to the sketch's brightness",
      ja: "文字の色を作品の明るさに合わせる",
    },
    default: true,
  },
  /*
   * 作品の上のコードの文字に付ける影のぼかし (px — ADR 0076)。影の色は文字の反対側で
   * 決まるので、設定はぼかしだけ。既定は 0 で、影を付けない (ADR 1276)。
   */
  textShadowBlur: {
    kind: "number",
    label: { en: "Shadow blur", ja: "影のぼかし" },
    min: 0,
    max: 8,
    step: 1,
    default: 0,
  },

  cursorColor: {
    kind: "color",
    label: { en: "Color", ja: "色" },
    default: "#ffffff",
  },
  cursorOpacity: {
    kind: "number",
    label: { en: "Opacity", ja: "不透明度" },
    min: 0.2,
    max: 1,
    step: 0.05,
    default: 0.8,
  },
  cursorWidth: {
    kind: "number",
    label: { en: "Width", ja: "太さ" },
    min: 1,
    max: 4,
    step: 1,
    default: 2,
    unit: "px",
  },
  cursorStyle: {
    kind: "enum",
    label: { en: "Shape", ja: "形" },
    options: [
      { value: "line", label: { en: "Line", ja: "線" } },
      { value: "line-thin", label: { en: "Thin line", ja: "細い線" } },
      { value: "block", label: { en: "Block", ja: "ブロック" } },
      {
        value: "block-outline",
        label: { en: "Block outline", ja: "ブロック (枠)" },
      },
      { value: "underline", label: { en: "Underline", ja: "下線" } },
      {
        value: "underline-thin",
        label: { en: "Thin underline", ja: "細い下線" },
      },
    ],
    default: "line",
  },
  cursorBlinking: {
    kind: "enum",
    label: { en: "Blinking", ja: "点滅" },
    options: [
      { value: "blink", label: { en: "Blink", ja: "点滅" } },
      { value: "smooth", label: { en: "Smooth", ja: "なめらか" } },
      { value: "phase", label: { en: "Phase", ja: "フェーズ" } },
      { value: "expand", label: { en: "Expand", ja: "拡大" } },
      { value: "solid", label: { en: "Solid", ja: "点滅しない" } },
    ],
    default: "blink",
  },

  cursorSmoothMove: {
    kind: "boolean",
    label: { en: "Smooth movement", ja: "なめらかに動かす" },
    default: false,
  },

  selectionColor: {
    kind: "color",
    label: { en: "Selection color", ja: "選択範囲の色" },
    default: "#ffffff",
  },
  selectionOpacity: {
    kind: "number",
    label: { en: "Selection strength", ja: "選択範囲の濃さ" },
    min: 0,
    max: 0.5,
    step: 0.05,
    default: 0.15,
  },
  currentLineColor: {
    kind: "color",
    label: { en: "Current line color", ja: "現在行の色" },
    default: "#ffffff",
  },
  currentLineOpacity: {
    kind: "number",
    label: { en: "Current line strength", ja: "現在行の濃さ" },
    min: 0,
    max: 0.3,
    step: 0.01,
    default: 0.05,
  },

  highlightOccurrences: {
    kind: "boolean",
    label: {
      en: "Highlight the same name elsewhere",
      ja: "同じ名前をほかの行でも目立たせる",
    },
    default: false,
  },

  /** 狭い画面では効かない (余白を詰めたままにする — editor-chrome.css)。 */
  edgePadding: {
    kind: "number",
    label: { en: "Margin from the screen edge", ja: "画面の端からの余白" },
    min: 8,
    max: 64,
    step: 4,
    default: 32,
    unit: "px",
  },
  cursorSurroundingLines: {
    kind: "number",
    label: {
      en: "Lines kept above and below the cursor",
      ja: "カーソルの上下に残す行",
    },
    min: 0,
    max: 10,
    step: 1,
    default: 0,
  },
  scrollBeyondLastLine: {
    kind: "boolean",
    label: { en: "Scroll past the last line", ja: "最後の行より下まで送る" },
    default: false,
  },
  scrollbar: {
    kind: "boolean",
    label: { en: "Show the scrollbar", ja: "スクロールバーを出す" },
    default: false,
  },

  tabSize: {
    kind: "number",
    label: { en: "Tab size", ja: "タブ幅" },
    min: 2,
    max: 8,
    step: 1,
    default: 2,
  },
  wordWrap: {
    kind: "enum",
    label: { en: "Word wrap", ja: "折り返し" },
    options: [
      { value: "on", label: { en: "At the edge", ja: "端で折り返す" } },
      { value: "bounded", label: { en: "At a column", ja: "桁数で折り返す" } },
      { value: "off", label: { en: "Off", ja: "しない" } },
    ],
    default: "on",
  },
  /** 「桁数で折り返す」を選んだときだけ効く。それより狭い画面では端で折り返す。 */
  wrapColumn: {
    kind: "number",
    label: { en: "Column to wrap at", ja: "折り返す桁数" },
    min: 40,
    max: 160,
    step: 5,
    default: 80,
  },
  wrappingIndent: {
    kind: "enum",
    label: { en: "Indent wrapped lines", ja: "折り返した行の字下げ" },
    options: [
      { value: "none", label: { en: "None", ja: "なし" } },
      { value: "same", label: { en: "Same as the line", ja: "元の行と同じ" } },
      { value: "indent", label: { en: "One level deeper", ja: "1 段深く" } },
    ],
    default: "same",
  },
  tabIndent: {
    kind: "boolean",
    label: { en: "Indent with tabs", ja: "字下げにタブ文字を使う" },
    default: false,
  },
  renderWhitespace: {
    kind: "enum",
    label: { en: "Show whitespace", ja: "空白の表示" },
    options: [
      { value: "none", label: { en: "None", ja: "なし" } },
      { value: "boundary", label: { en: "Boundary", ja: "境界" } },
      { value: "selection", label: { en: "Selection", ja: "選択範囲" } },
      { value: "trailing", label: { en: "Trailing", ja: "行末" } },
      { value: "all", label: { en: "All", ja: "すべて" } },
    ],
    default: "none",
  },
  indentGuides: {
    kind: "boolean",
    label: { en: "Indent guides", ja: "インデントガイド" },
    default: false,
  },
  bracketPairGuides: {
    kind: "boolean",
    label: { en: "Bracket guides", ja: "括弧のガイド" },
    default: false,
  },
  bracketColors: {
    kind: "boolean",
    label: { en: "Color brackets by depth", ja: "括弧を深さで色分け" },
    default: false,
  },
  bracketMatching: {
    kind: "boolean",
    label: { en: "Highlight matching brackets", ja: "対応する括弧の強調" },
    default: false,
  },
  folding: {
    kind: "boolean",
    label: { en: "Fold blocks", ja: "まとまりを折りたたむ" },
    default: false,
  },
  smoothScrolling: {
    kind: "boolean",
    label: { en: "Smooth scrolling", ja: "なめらかなスクロール" },
    default: true,
  },
  stickyScroll: {
    kind: "boolean",
    label: { en: "Sticky scroll", ja: "スティッキースクロール" },
    default: false,
  },
  /**
   * 型の誤りに赤線を引く (Issue #104 の段階 2)。
   *
   * 既定はオフ。instance mode や型定義の無いライブラリ (ml5 など) を使うスケッチに
   * 誤検知が出るため。オンにしたときの緩め方は code-editor.ts の
   * `configureJavaScriptDiagnostics`。
   */
  semanticDiagnostics: {
    kind: "boolean",
    label: {
      en: "Underline type errors (typos, missing arguments)",
      ja: "型の誤りに赤線を引く (名前の打ち間違い・引数の不足など)",
    },
    default: false,
  },

  /** 切っても、キー (Ctrl+Space) で呼べる。 */
  quickSuggestions: {
    kind: "boolean",
    label: { en: "Suggest while typing", ja: "打っている間に候補を出す" },
    default: true,
  },
  acceptOnEnter: {
    kind: "boolean",
    label: { en: "Accept a suggestion with Enter", ja: "Enter で候補を確定" },
    default: true,
  },
  parameterHints: {
    kind: "boolean",
    label: { en: "Show argument hints", ja: "引数のヒントを出す" },
    default: true,
  },
  hoverInfo: {
    kind: "boolean",
    label: { en: "Show descriptions on hover", ja: "名前に重ねると説明を出す" },
    default: true,
  },
  colorSwatches: {
    kind: "boolean",
    label: { en: "Show color swatches", ja: "色の値に見本を付ける" },
    default: true,
  },
  autoClose: {
    kind: "boolean",
    label: { en: "Close brackets and quotes", ja: "括弧と引用符を閉じる" },
    default: true,
  },
  formatOnPaste: {
    kind: "boolean",
    label: { en: "Format pasted code", ja: "貼り付けたコードを整形" },
    default: false,
  },

  transitionId: {
    kind: "enum",
    label: { en: "Transition", ja: "切り替え" },
    options: TRANSITION_OPTIONS,
    default: DEFAULT_TRANSITION_ID,
  },
  transitionMs: {
    kind: "number",
    label: { en: "Length", ja: "長さ" },
    min: MIN_TRANSITION_MS,
    max: MAX_TRANSITION_MS,
    step: 50,
    default: DEFAULT_TRANSITION_MS,
    unit: "ms",
  },

  pointerToSketch: {
    kind: "boolean",
    label: {
      en: "Send the mouse position over the editor to the sketch",
      ja: "エディタ上のマウスの位置をスケッチへ渡す",
    },
    default: true,
  },

  /**
   * 編集画面の配置 (#182 / ADR 0032)。右上の表示モードの「分割」(#312) と
   * ⌘/Ctrl + Shift + `\` で切り替える。パネルには出さない (`HIDDEN_SETTING_KEYS`)。
   *
   * 既定は重ね表示 (要件 3.1 のライブコーディング体験)。分割表示はスケッチの絵柄で
   * コードが読みにくいときの逃げ道。
   */
  layout: {
    kind: "enum",
    label: { en: "Layout", ja: "配置" },
    options: [
      {
        value: "overlay",
        label: {
          en: "Overlay (editor over the sketch)",
          ja: "重ねる (スケッチの上にエディタ)",
        },
      },
      {
        value: "split",
        label: {
          en: "Side by side (editor left, sketch right)",
          ja: "左右に並べる (左にエディタ・右にスケッチ)",
        },
      },
    ],
    default: "overlay",
  },
  /**
   * 分割表示でエディタ側が占める幅の割合 (ADR 0032)。仕切りのドラッグで変えるので、
   * パネルには出さない (`HIDDEN_SETTING_KEYS`)。
   */
  splitRatio: {
    kind: "number",
    label: { en: "Split ratio", ja: "分割表示の比率" },
    min: 0.2,
    max: 0.8,
    step: 0.01,
    default: 0.5,
  },

  defaultVisibility: {
    kind: "enum",
    label: { en: "Visibility", ja: "公開範囲" },
    options: VISIBILITY_OPTIONS,
    // 既定は限定公開。ギャラリー (フィード・検索・タグ) に載せるのは本人が公開を
    // 選んだときだけにする — 書きかけが黙って人目に出る方向へ倒さない。
    // 既に保存された設定は本人の選択と区別できないので書き換えない。
    default: "unlisted",
  },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTING_DEFS;

/** 定義 1 つが持つ値の型。enum は選択肢のリテラル union になる。 */
type ValueOf<D extends SettingDef> = D extends { readonly kind: "number" }
  ? number
  : D extends { readonly kind: "boolean" }
    ? boolean
    : D extends {
          readonly kind: "enum";
          readonly options: readonly { readonly value: infer V }[];
        }
      ? V
      : string;

/**
 * 設定 1 式。
 *
 * 各キーの型は定義から導出する。`wordWrap` が `"on" | "off"` になるので、
 * Monaco のオプションへそのまま渡しても型が通る (文字列に緩めない)。
 */
export type EditorSettings = {
  readonly [K in SettingKey]: ValueOf<(typeof SETTING_DEFS)[K]>;
};

/**
 * パネルに出さない設定。**別の操作で変える値**だけを載せる。
 *
 * - `layout`: 帯の表示モードの「分ける」(#312 → #633 / ADR 0099 決定 4) で変える。
 *   コードを出したときの並べ方で、「コード」で隠している間も覚えている。
 *   パネルにも置くと、同じ切り替えの入口が 2 つに割れる
 * - `fontFamily`・`fontSize`・`lineHeight`・`adaptTextColor`・`textShadowBlur`: 右のパネルの
 *   「表示」のタブで、画面を見ながら変える (#1275)
 * - `splitRatio`: 分割表示の仕切りをドラッグして変える (ADR 0032)。スライダーを
 *   並べても、仕切りを動かすほうが速くて分かりやすい
 *
 * パネルの並び (`SETTING_SECTIONS`) とこの表で、宣言をちょうど 1 度ずつ覆う
 * (settings.test.ts)。入れ忘れた項目が「誰も触れない設定」にならないようにするため。
 */
export const HIDDEN_SETTING_KEYS: readonly SettingKey[] = [
  "layout",
  "splitRatio",
  "fontFamily",
  "fontSize",
  "lineHeight",
  "adaptTextColor",
  "textShadowBlur",
];

/** 設定パネルの群 1 つ。 */
export interface SettingGroup {
  /**
   * 群の見出し。省くと**折りたたまない平らな群**になる — 節にその群しか無く、
   * 節の見出しが群の名前を兼ねるとき (同じ名前を 2 段に重ねない)。
   */
  readonly title?: Localized;
  readonly keys: readonly SettingKey[];
  /**
   * 開いた状態で出す群 (#41 の 4)。
   *
   * 群はアコーディオンなので、既定では折りたたんで見出しだけを並べる。8 群 30 項目を
   * 全部広げると、探している項目までスクロールで辿ることになる。**最初に触る
   * ところだけ開けておく** — 配色は「まず自分の見た目にする」設定で、
   * 開いた人がほぼ必ず通る。
   */
  readonly defaultOpen?: boolean;
  /**
   * 群の先頭にサイトのテーマの行を置く (#507 / ADR 1298)。
   *
   * サイトのテーマは**この表の設定ではない** — 端末ごとの `localStorage` に覚え、
   * アカウントには保存しない。それでも「自分の見え方」としてはコードの配色と同じ問い
   * なので、パネルの上では同じ群に並べる。値の読み書きは scripts/ui/page-theme.ts。
   */
  readonly siteTheme?: boolean;
}

/**
 * 設定パネルの節。性格の違う設定を見出しで分ける (#313)。
 *
 * パネルには「自分の見え方 (と書き心地)」と「新しく作る作品の既定値」という、
 * 効く先の違う 2 種類が載る。前者は今のエディタの見た目にすぐ効き、後者は次に作る
 * 作品の公開範囲とライセンスにだけ効く。同じ格の群として 1 列に並べると、どちらも
 * 「今の自分の画面の設定」に見えるので、節の見出しで分ける。
 */
export interface SettingSection {
  readonly title: Localized;
  /** 見出しの下に添える 1 文。効く先が見出しだけでは伝わらないときに。 */
  readonly note?: Localized;
  readonly groups: readonly SettingGroup[];
}

/** 設定パネルの並び。ここに載せないキーは UI に出ない。 */
export const SETTING_SECTIONS: readonly SettingSection[] = [
  {
    title: { en: "Your view", ja: "自分の見え方" },
    groups: [
      {
        title: { en: "Theme", ja: "テーマ" },
        keys: ["editorTheme"],
        siteTheme: true,
        defaultOpen: true,
      },
      {
        title: { en: "Text", ja: "文字" },
        keys: ["fontWeight", "letterSpacing", "codeOpacity", "fontLigatures"],
      },
      {
        title: { en: "Line numbers", ja: "行番号" },
        keys: ["lineNumbers", "lineNumberOpacity"],
      },
      {
        title: { en: "Cursor", ja: "カーソル" },
        keys: [
          "cursorColor",
          "cursorOpacity",
          "cursorWidth",
          "cursorStyle",
          "cursorBlinking",
          "cursorSmoothMove",
        ],
      },
      {
        title: { en: "Selection and current line", ja: "選択と現在行" },
        keys: [
          "selectionColor",
          "selectionOpacity",
          "currentLineColor",
          "currentLineOpacity",
          "highlightOccurrences",
        ],
      },
      {
        title: { en: "Margin and scrolling", ja: "余白とスクロール" },
        keys: [
          "edgePadding",
          "cursorSurroundingLines",
          "scrollBeyondLastLine",
          "smoothScrolling",
          "stickyScroll",
          "scrollbar",
        ],
      },
      {
        title: { en: "Wrapping and indentation", ja: "折り返しと字下げ" },
        keys: [
          "wordWrap",
          "wrapColumn",
          "wrappingIndent",
          "tabSize",
          "tabIndent",
          "renderWhitespace",
          "indentGuides",
        ],
      },
      {
        title: { en: "Brackets and folding", ja: "括弧と折りたたみ" },
        keys: [
          "bracketMatching",
          "bracketColors",
          "bracketPairGuides",
          "autoClose",
          "folding",
        ],
      },
      {
        title: { en: "Suggestions and checks", ja: "補完と確認" },
        keys: [
          "quickSuggestions",
          "acceptOnEnter",
          "parameterHints",
          "hoverInfo",
          "colorSwatches",
          "formatOnPaste",
          "semanticDiagnostics",
        ],
      },
      {
        title: { en: "Rerun transition", ja: "再実行の演出" },
        keys: ["transitionId", "transitionMs"],
      },
      // 透過エディタの下のスケッチへマウスの動きを届けるか (ADR 0028)。マウスに
      // 反応して描き足すスケッチでは、コードを書く手の動きまで描画に残るので
      // 切れるようにする。
      {
        title: { en: "Input to the sketch", ja: "スケッチへの入力" },
        keys: ["pointerToSketch"],
      },
    ],
  },
  {
    // 保存のたびに尋ねる代わりに、ここで 1 度決める (#87 の段階 5)。**新しく作る作品**の
    // 既定で、既にある作品は帯の「共有」から変える。群が 1 つなので見出しは節が兼ね、
    // 折りたたまずに出す。ライセンスはここに無い — すべての作品が CC BY 4.0 で、選ばせ
    // ない (ADR 0098)。迷わないよう、そのことを説明で言っておく。
    title: { en: "New sketches", ja: "新しい作品の既定" },
    note: {
      en: "Applies to sketches you create from now on. Change existing ones from Share. Every sketch is licensed CC BY 4.0.",
      ja: "これから作る作品に効きます。既にある作品は「共有」から変えます。ライセンスはすべて CC BY 4.0 です。",
    },
    groups: [{ keys: ["defaultVisibility"] }],
  },
];

/** 節をならした群の並び。 */
export const SETTING_GROUPS: readonly SettingGroup[] = SETTING_SECTIONS.flatMap(
  (section) => section.groups
);
