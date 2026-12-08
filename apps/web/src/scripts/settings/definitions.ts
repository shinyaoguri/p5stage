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
} from "@p5stage/shared";

import { DEFAULT_THEME_NAME, THEME_OPTIONS } from "../editor/themes";
import {
  DEFAULT_LICENSE,
  LICENSES,
  licenseOptionLabel,
} from "../../lib/sketches/license";
import type { Visibility } from "../../lib/sketches/sketch";

/** 選択肢 1 つ分。 */
export interface SettingOption {
  readonly value: string;
  readonly label: string;
}

/** 数値。UI ではスライダーになる。 */
export interface NumberSettingDef {
  readonly kind: "number";
  readonly label: string;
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
  readonly label: string;
  readonly default: boolean;
}

/** 決まった選択肢。UI では `<select>` になる。 */
export interface EnumSettingDef {
  readonly kind: "enum";
  readonly label: string;
  readonly options: readonly SettingOption[];
  readonly default: string;
}

/** `#rrggbb` の色。UI ではカラーピッカーになる。 */
export interface ColorSettingDef {
  readonly kind: "color";
  readonly label: string;
  readonly default: string;
}

/** 自由入力の文字列。UI ではテキスト欄になる。 */
export interface TextSettingDef {
  readonly kind: "text";
  readonly label: string;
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
 * ついてだけで、既にある作品には遡らない (既にある作品は作品メニューから変える — #165)。
 *
 * 限定公開は secret gist であって private ではない (要件 3.4)。選択肢の文言で
 * そのことを言う — ここが唯一その説明の出る場所になる。
 */
const VISIBILITY_OPTIONS = [
  { value: "public", label: "公開 (ギャラリーに載る)" },
  { value: "unlisted", label: "限定公開 (URL を知る人は見られる)" },
] as const satisfies readonly { value: Visibility; label: string }[];

/**
 * 保存するときのライセンス (#289 / ADR 0044 の決定 2)。
 *
 * 公開範囲と同じく、保存のたびに尋ねずここで 1 度決める (保存のダイアログは #87 で
 * 廃止した)。決めるのは**新しく作る作品**についてだけで、既にある作品は作品の情報から
 * 変える。並びと名前は `LICENSES` から作る (選べる値を 2 か所に書かない)。
 */
const LICENSE_OPTIONS = LICENSES.map((license) => ({
  value: license,
  label: licenseOptionLabel(license),
}));

export const SETTING_DEFS = {
  editorTheme: {
    kind: "enum",
    label: "配色",
    options: THEME_OPTIONS,
    default: DEFAULT_THEME_NAME,
  },

  fontFamily: {
    kind: "text",
    label: "書体",
    default: DEFAULT_FONT_FAMILY,
    placeholder: "例: 'Source Code Pro', monospace",
  },
  fontSize: {
    kind: "number",
    label: "サイズ",
    min: 10,
    max: 48,
    step: 1,
    default: 14,
    unit: "px",
  },
  fontWeight: {
    kind: "number",
    label: "太さ",
    min: 100,
    max: 900,
    step: 100,
    default: 400,
  },
  lineHeight: {
    kind: "number",
    label: "行の高さ",
    min: 1,
    max: 2,
    step: 0.1,
    default: 1.5,
  },

  textOpacity: {
    kind: "number",
    label: "不透明度",
    min: 0.2,
    max: 1,
    step: 0.05,
    default: 0.9,
  },
  textShadowBlur: {
    kind: "number",
    label: "影のぼかし",
    min: 0,
    max: 10,
    step: 1,
    default: 3,
    unit: "px",
  },
  textShadowColor: {
    kind: "color",
    label: "影の色",
    default: "#000000",
  },
  lineNumberOpacity: {
    kind: "number",
    label: "行番号の不透明度",
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.3,
  },

  cursorColor: { kind: "color", label: "色", default: "#ffffff" },
  cursorOpacity: {
    kind: "number",
    label: "不透明度",
    min: 0.2,
    max: 1,
    step: 0.05,
    default: 0.8,
  },
  cursorWidth: {
    kind: "number",
    label: "太さ",
    min: 1,
    max: 4,
    step: 1,
    default: 2,
    unit: "px",
  },
  cursorStyle: {
    kind: "enum",
    label: "形",
    options: [
      { value: "line", label: "線" },
      { value: "line-thin", label: "細い線" },
      { value: "block", label: "ブロック" },
      { value: "block-outline", label: "ブロック (枠)" },
      { value: "underline", label: "下線" },
      { value: "underline-thin", label: "細い下線" },
    ],
    default: "line",
  },
  cursorBlinking: {
    kind: "enum",
    label: "点滅",
    options: [
      { value: "blink", label: "点滅" },
      { value: "smooth", label: "なめらか" },
      { value: "phase", label: "フェーズ" },
      { value: "expand", label: "拡大" },
      { value: "solid", label: "点滅しない" },
    ],
    default: "blink",
  },

  selectionOpacity: {
    kind: "number",
    label: "選択範囲の濃さ",
    min: 0,
    max: 0.5,
    step: 0.05,
    default: 0.15,
  },
  currentLineColor: { kind: "color", label: "現在行の色", default: "#ffffff" },
  currentLineOpacity: {
    kind: "number",
    label: "現在行の濃さ",
    min: 0,
    max: 0.3,
    step: 0.01,
    default: 0.05,
  },

  suggestBackgroundOpacity: {
    kind: "number",
    label: "背景の濃さ",
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.4,
  },
  suggestBlur: {
    kind: "number",
    label: "背景のぼかし",
    min: 0,
    max: 20,
    step: 1,
    default: 8,
    unit: "px",
  },
  suggestTextOpacity: {
    kind: "number",
    label: "文字の不透明度",
    min: 0.2,
    max: 1,
    step: 0.05,
    default: 0.5,
  },

  tabSize: {
    kind: "number",
    label: "タブ幅",
    min: 2,
    max: 8,
    step: 1,
    default: 2,
  },
  wordWrap: {
    kind: "enum",
    label: "折り返し",
    options: [
      { value: "on", label: "する" },
      { value: "off", label: "しない" },
    ],
    default: "on",
  },
  renderWhitespace: {
    kind: "enum",
    label: "空白の表示",
    options: [
      { value: "none", label: "なし" },
      { value: "boundary", label: "境界" },
      { value: "selection", label: "選択範囲" },
      { value: "trailing", label: "行末" },
      { value: "all", label: "すべて" },
    ],
    default: "none",
  },
  indentGuides: {
    kind: "boolean",
    label: "インデントガイド",
    default: false,
  },
  bracketPairGuides: {
    kind: "boolean",
    label: "括弧のガイド",
    default: false,
  },
  bracketMatching: {
    kind: "boolean",
    label: "対応する括弧の強調",
    default: false,
  },
  smoothScrolling: {
    kind: "boolean",
    label: "なめらかなスクロール",
    default: true,
  },
  stickyScroll: {
    kind: "boolean",
    label: "スティッキースクロール",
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
    label: "型の誤りに赤線を引く (名前の打ち間違い・引数の不足など)",
    default: false,
  },

  transitionId: {
    kind: "enum",
    label: "切り替え",
    options: TRANSITION_OPTIONS,
    default: DEFAULT_TRANSITION_ID,
  },
  transitionMs: {
    kind: "number",
    label: "長さ",
    min: MIN_TRANSITION_MS,
    max: MAX_TRANSITION_MS,
    step: 50,
    default: DEFAULT_TRANSITION_MS,
    unit: "ms",
  },

  pointerToSketch: {
    kind: "boolean",
    label: "エディタ上のマウスの位置をスケッチへ渡す",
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
    label: "配置",
    options: [
      { value: "overlay", label: "重ねる (スケッチの上にエディタ)" },
      { value: "split", label: "左右に並べる (左にエディタ・右にスケッチ)" },
    ],
    default: "overlay",
  },
  /**
   * 分割表示でエディタ側が占める幅の割合 (ADR 0032)。仕切りのドラッグで変えるので、
   * パネルには出さない (`HIDDEN_SETTING_KEYS`)。
   */
  splitRatio: {
    kind: "number",
    label: "分割表示の比率",
    min: 0.2,
    max: 0.8,
    step: 0.01,
    default: 0.5,
  },

  defaultVisibility: {
    kind: "enum",
    label: "公開範囲",
    options: VISIBILITY_OPTIONS,
    // 既定は限定公開。ギャラリー (フィード・検索・タグ) に載せるのは本人が公開を
    // 選んだときだけにする — 書きかけが黙って人目に出る方向へ倒さない。
    // 既に保存された設定は本人の選択と区別できないので書き換えない。
    default: "unlisted",
  },

  defaultLicense: {
    kind: "enum",
    label: "ライセンス",
    options: LICENSE_OPTIONS,
    // 既定は CC BY-SA 4.0 (決定 2)。派生の連鎖を開いたまま保ちながら、作者の
    // クレジットを必ず残せる。新しい作品に未指定は選ばせない (決定 5) ので、
    // 選択肢にも未指定は無い。
    default: DEFAULT_LICENSE,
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
 * - `layout`: 右上の表示モード (重ね・編集 / 重ね・操作 / 分割 — #312) で変える。
 *   分割の間は操作モードを抜けるので、配置は操作モードと 1 つの切り替えになっている。
 *   パネルにも置くと、同じ切り替えの入口が 2 つに割れる
 * - `splitRatio`: 分割表示の仕切りをドラッグして変える (ADR 0032)。スライダーを
 *   並べても、仕切りを動かすほうが速くて分かりやすい
 *
 * パネルの並び (`SETTING_SECTIONS`) とこの表で、宣言をちょうど 1 度ずつ覆う
 * (settings.test.ts)。入れ忘れた項目が「誰も触れない設定」にならないようにするため。
 */
export const HIDDEN_SETTING_KEYS: readonly SettingKey[] = [
  "layout",
  "splitRatio",
];

/** 設定パネルの群 1 つ。 */
export interface SettingGroup {
  /**
   * 群の見出し。省くと**折りたたまない平らな群**になる — 節にその群しか無く、
   * 節の見出しが群の名前を兼ねるとき (同じ名前を 2 段に重ねない)。
   */
  readonly title?: string;
  readonly keys: readonly SettingKey[];
  /**
   * 開いた状態で出す群 (#41 の 4)。
   *
   * 群はアコーディオンなので、既定では折りたたんで見出しだけを並べる。8 群 30 項目を
   * 全部広げると、探している項目までスクロールで辿ることになる。**最初に触る
   * ところだけ開けておく** — 配色と書体は「まず自分の見た目にする」設定で、
   * 開いた人がほぼ必ず通る。
   */
  readonly defaultOpen?: boolean;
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
  readonly title: string;
  /** 見出しの下に添える 1 文。効く先が見出しだけでは伝わらないときに。 */
  readonly note?: string;
  readonly groups: readonly SettingGroup[];
}

/** 設定パネルの並び。ここに載せないキーは UI に出ない。 */
export const SETTING_SECTIONS: readonly SettingSection[] = [
  {
    title: "自分の見え方",
    groups: [
      { title: "テーマ", keys: ["editorTheme"], defaultOpen: true },
      {
        title: "フォント",
        keys: ["fontFamily", "fontSize", "fontWeight", "lineHeight"],
        defaultOpen: true,
      },
      {
        title: "文字",
        keys: [
          "textOpacity",
          "textShadowBlur",
          "textShadowColor",
          "lineNumberOpacity",
        ],
      },
      {
        title: "カーソル",
        keys: [
          "cursorColor",
          "cursorOpacity",
          "cursorWidth",
          "cursorStyle",
          "cursorBlinking",
        ],
      },
      {
        title: "選択と現在行",
        keys: ["selectionOpacity", "currentLineColor", "currentLineOpacity"],
      },
      {
        title: "補完候補",
        keys: ["suggestBackgroundOpacity", "suggestBlur", "suggestTextOpacity"],
      },
      {
        title: "編集",
        keys: [
          "tabSize",
          "wordWrap",
          "renderWhitespace",
          "indentGuides",
          "bracketPairGuides",
          "bracketMatching",
          "smoothScrolling",
          "stickyScroll",
          "semanticDiagnostics",
        ],
      },
      { title: "再実行の演出", keys: ["transitionId", "transitionMs"] },
      // 透過エディタの下のスケッチへマウスの動きを届けるか (ADR 0028)。マウスに
      // 反応して描き足すスケッチでは、コードを書く手の動きまで描画に残るので
      // 切れるようにする。
      { title: "スケッチへの入力", keys: ["pointerToSketch"] },
    ],
  },
  {
    // 保存のたびに尋ねる代わりに、ここで 1 度決める (#87 の段階 5)。どちらも
    // **新しく作る作品**の既定で、既にある作品は作品メニューから変える。同じ問いの
    // 2 項目なので 1 つの群にまとめる (#289)。群が 1 つなので見出しは節が兼ね、
    // 折りたたまずに出す (2 項目しか無く、折りたたむと開く手間だけが増える)。
    title: "新しい作品の既定",
    note: "新しく作る作品にだけ効きます。既にある作品は作品メニューから変えます。",
    groups: [{ keys: ["defaultVisibility", "defaultLicense"] }],
  },
];

/** 節をならした群の並び。 */
export const SETTING_GROUPS: readonly SettingGroup[] = SETTING_SECTIONS.flatMap(
  (section) => section.groups
);
