/**
 * 設定 → Monaco のオプション。
 *
 * CSS で触れる層は css-variables.ts が持ち、ここは **Monaco が自前で管理する層**
 * (フォント・折り返し・ガイド・カーソルの形) だけを組み立てる。両者は
 * 重ならないようにしてある。同じ見た目を CSS と Monaco の両方から指定すると、
 * `!important` の勝ち負けで「設定を変えても片方しか効かない」状態になる。
 *
 * DOM を作らない純関数なので、設定値の翻訳 (真偽値 → Monaco の語彙) を
 * ブラウザ無しで確かめられる。
 */

import type { editor } from "monaco-editor";

import type { ColorScheme } from "../../lib/theme";
import { resolveThemeName } from "../editor/themes";
import type { EditorSettings } from "./definitions";

/**
 * 生成時にも更新時にも渡せるオプション。
 *
 * `lineHeight` は Monaco では px。設定の「行の高さ」はフォントサイズに対する
 * 倍率なので、ここで掛けてから渡す。
 */
export function editorOptionsFor(
  settings: EditorSettings,
  scheme: ColorScheme = "dark"
): editor.IEditorOptions & editor.IGlobalEditorOptions {
  return {
    // 既定の配色は、サイトの地が明るいとき紙の影の版に読み替える (ADR 1298)。
    theme: resolveThemeName(settings.editorTheme, scheme),
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    fontWeight: `${settings.fontWeight}`,
    lineHeight: settings.lineHeight * settings.fontSize,
    letterSpacing: settings.letterSpacing,
    fontLigatures: settings.fontLigatures,
    lineNumbers: settings.lineNumbers,
    wordWrap: settings.wordWrap,
    wordWrapColumn: settings.wrapColumn,
    wrappingIndent: settings.wrappingIndent,
    renderWhitespace: settings.renderWhitespace,
    cursorStyle: settings.cursorStyle,
    cursorBlinking: settings.cursorBlinking,
    // カーソルの幅は Monaco 側に持たせる (CSS で固定すると、ブロックや下線を
    // 選んでも線の幅に潰れる)。Monaco はカーソルが線のときだけこの値を使う。
    cursorWidth: settings.cursorWidth,
    cursorSmoothCaretAnimation: settings.cursorSmoothMove ? "on" : "off",
    cursorSurroundingLines: settings.cursorSurroundingLines,
    // 色は editor-overlay.css が選択範囲と同じにする。
    occurrencesHighlight: settings.highlightOccurrences ? "singleFile" : "off",
    selectionHighlight: settings.highlightOccurrences,
    // 対応括弧の強調は既定 off。スケッチの上では、動く枠は文字より目に付く。
    matchBrackets: settings.bracketMatching ? "always" : "never",
    guides: {
      indentation: settings.indentGuides,
      highlightActiveIndentation: settings.indentGuides,
      bracketPairs: settings.bracketPairGuides,
      highlightActiveBracketPair: settings.bracketPairGuides,
    },
    smoothScrolling: settings.smoothScrolling,
    stickyScroll: { enabled: settings.stickyScroll },
    scrollBeyondLastLine: settings.scrollBeyondLastLine,
    scrollbar: {
      vertical: settings.scrollbar ? "auto" : "hidden",
      horizontal: settings.scrollbar ? "auto" : "hidden",
      // 既定の 14px は作品を隠しすぎる。隠している間も幅は折り返しに効くので、既定のままにする。
      verticalScrollbarSize: settings.scrollbar ? 8 : 14,
      horizontalScrollbarSize: settings.scrollbar ? 8 : 12,
    },
    folding: settings.folding,
    // `true` は文字列とコメントの中でも候補を出す意味になるので、Monaco の既定を書き下す。
    quickSuggestions: settings.quickSuggestions
      ? { other: true, comments: false, strings: false }
      : false,
    suggestOnTriggerCharacters: settings.quickSuggestions,
    acceptSuggestionOnEnter: settings.acceptOnEnter ? "on" : "off",
    parameterHints: { enabled: settings.parameterHints },
    hover: { enabled: settings.hoverInfo ? "on" : "off" },
    colorDecorators: settings.colorSwatches,
    autoClosingBrackets: settings.autoClose ? "languageDefined" : "never",
    autoClosingQuotes: settings.autoClose ? "languageDefined" : "never",
    formatOnPaste: settings.formatOnPaste,
  };
}

/**
 * モデル側のオプション。
 *
 * Monaco の中はさらに**エディタが持つ層**と**モデルが持つ層**に分かれていて、
 * ここは後者。タブ幅がそうで、括弧の色分けもそうだった (#22)。
 *
 * 括弧の色分けを見ているのは `TextModel` の `bracketPairColorizationOptions` で、
 * 既定は有効。`monaco.editor.create()` に `bracketPairColorization` を渡しても、
 * その値をモデルへ配るのは configuration service を読む `ModelService` だけなので、
 * 自前で作ったモデル (code-editor.ts) には届かない — **エディタのオプションとしては
 * 無効になるのに括弧は色付いたまま**、という食い違いになる。
 *
 * 色分けは既定では出さない。スケッチの上に文字を浮かせる構成 (要件 3.1) で、色の数を
 * 増やさないため。
 */
export function modelOptionsFor(
  settings: EditorSettings
): editor.ITextModelUpdateOptions {
  return {
    tabSize: settings.tabSize,
    insertSpaces: !settings.tabIndent,
    bracketColorizationOptions: {
      enabled: settings.bracketColors,
      independentColorPoolPerBracketType: false,
    },
  };
}
