/**
 * p5.js のスニペットを補完の候補として出す (Issue #194)。
 *
 * 一覧と、出す場所の判定は snippet-completion.ts (Monaco に触れない純ロジック)。
 * ここはその結果を Monaco の候補の形に直すだけ。
 *
 * **型定義の補完 (ADR 0021) と同じ場所に出る。** `mouse` と打てば、言語サービスの
 * `mouseX` や `mousePressed` (関数の名前) と、こちらの `mousePressed` (骨組み) が
 * 同じリストに並ぶ。見分けと並びは次のとおりにしてある。
 *
 * - 見分け: 種類は `Snippet` (アイコンが変わる)。名前の横に、いつ呼ばれるかの説明を
 *   常に出す (言語サービスの候補は、選ぶまで名前しか出ない)
 * - 並び: p5 が呼ぶ関数の骨組みは**型定義の候補より先**。出すのは関数の外の文の頭で、
 *   そこに `mousePressed` と書く用は骨組みのほかに無い (名前だけ入っても呼び出しにも
 *   定義にもならない)。`class` と `for` は**後ろ**。キーワードとして続きを手で書く
 *   人のほうが多く、先に置くと Enter のたびに骨組みが入る
 */

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import type { CompletionSource } from "./completion-sources";
import { monaco } from "./monaco";
import {
  snippetContext,
  snippetInsertText,
  snippetPlainText,
  snippetsAt,
  type Snippet,
} from "./snippet-completion";

const t = editorMessages(pageLocale());

/**
 * 並び順の頭に付ける文字。Monaco は、打った文字との一致の強さが同じ候補を
 * `sortText` の順に並べる。
 *
 * 言語サービスの候補の `sortText` は 2 桁の数字 (`"10"` 〜 `"18"`。TypeScript の
 * `SortText`) なので、`"0"` で始めればその前に、`"~"` で始めればその後ろに来る。
 *
 * 一致の強さのほうが先に効く。打った文字が名前と完全に一致する候補 (`set` と打った
 * ときの関数の `set`、`key` と打ったときの変数の `key`) は、骨組みより前に立つ。
 */
const SORT_BEFORE_TYPES = "0";
const SORT_AFTER_TYPES = "~";

/** 候補を選ぶ前に見せる中身。挿入してすぐの姿を、コードのブロックとして出す。 */
function preview(snippet: Snippet): monaco.IMarkdownString {
  const code = snippetPlainText(snippet).replaceAll("\t", "  ");
  return { value: ["```javascript", code, "```"].join("\n") };
}

/**
 * @param scriptsFor そのモデルが属する作品の、JavaScript のファイルの中身
 *   (そのモデル自身も含む)。属していなければ null。p5 が呼ぶ関数が既に書かれて
 *   いるかを見るのに使う。**候補を出すたびに訊く** (コピーを持たない)
 */
export function snippetCompletionSource(
  scriptsFor: (model: monaco.editor.ITextModel) => readonly string[] | null
): CompletionSource {
  return {
    language: "javascript",
    // 起動の文字は名乗らない。Monaco が単語の打ち始めに訊きに来るときにだけ答える
    // (文字列・コメントの中では、Monaco の既定が訊きに来ない)。
    provide(model, position) {
      // ファイルの頭からカーソルまでを渡す (関数の外かどうかは、その行だけでは
      // 決まらない)。呼ばれるのは単語の打ち始めで、1 文字ごとではない。
      const context = snippetContext(
        model.getValueInRange({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        }),
        model.getLineContent(position.lineNumber).slice(position.column - 1)
      );
      if (context === null) return [];

      const scripts = scriptsFor(model);
      if (scripts === null) return [];

      // 打っている単語を丸ごと置き換える。後ろには何も無い (あれば出していない)。
      const range = new monaco.Range(
        position.lineNumber,
        context.start + 1,
        position.lineNumber,
        position.column
      );

      return snippetsAt(context, scripts).map((snippet, index) => ({
        label: {
          label: snippet.label,
          description: snippet.description[pageLocale()],
        },
        kind: monaco.languages.CompletionItemKind.Snippet,
        detail: t.snippet,
        documentation: preview(snippet),
        insertText: snippetInsertText(snippet),
        insertTextRules:
          monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        filterText: snippet.label,
        // 同じ側の中では、一覧の順のまま並べる。
        sortText:
          (snippet.role === "entry-point"
            ? SORT_BEFORE_TYPES
            : SORT_AFTER_TYPES) + String(index).padStart(3, "0"),
        range,
      }));
    },
  };
}
