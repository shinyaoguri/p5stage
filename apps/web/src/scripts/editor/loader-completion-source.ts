/**
 * 読み込み関数の文字列引数に、作品のアセット名・ファイル名を候補として出す
 * (Issue #104 の段階 3)。
 *
 * 判定と絞り込みは loader-completion.ts (Monaco に触れない純ロジック)。ここは
 * その結果を Monaco の候補の形に直すだけ。
 *
 * **型定義の補完 (ADR 0021) とは場所が重ならない。** 言語サービスが文字列の中で
 * 候補を出すのは、引数の型が文字列リテラルの並びのとき (`textAlign("` の
 * `left` / `center` / `right` など。同じく引用符で出す — Issue #221 の
 * string-literal-completion-source.ts) だけで、読み込み関数の第 1 引数
 * (`string | Request`) には何も出さない。こちらは読み込み関数の中でしか出さない。
 */

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import type { CompletionSource } from "./completion-sources";
import {
  STRING_QUOTES,
  escapeForStringLiteral,
  loadableNames,
  loaderStringContext,
  type LoaderProject,
} from "./loader-completion";
import { monaco } from "./monaco";

const t = editorMessages(pageLocale());

/**
 * @param projectFor そのモデルが属する作品の今の姿。属していなければ null。
 *   **候補を出すたびに訊く** (コピーを持たない) ので、アセットの追加・削除も
 *   ファイルの追加・改名も、次に候補を出すときにはもう映っている
 */
export function loaderCompletionSource(
  projectFor: (model: monaco.editor.ITextModel) => LoaderProject | null
): CompletionSource {
  return {
    language: "javascript",
    // 引用符を打った瞬間に出す。文字列の中は Monaco の既定では自動で候補を
    // 出さない (`quickSuggestions.strings` がオフ) ので、名乗らないと Ctrl+Space を
    // 押すまで出ない。
    triggerCharacters: STRING_QUOTES,
    provide(model, position) {
      // 引用符を打つたびに呼ばれる。行を読むだけで済む判定を先にして、
      // 関係の無い文字列ではマニフェストに触らない。
      const line = model.getLineContent(position.lineNumber);
      const cursor = position.column - 1;
      const context = loaderStringContext(
        line.slice(0, cursor),
        line.slice(cursor)
      );
      if (context === null) return [];

      const project = projectFor(model);
      if (project === null) return [];

      // 文字列の中身を丸ごと置き換える。Monaco は範囲の頭からカーソルまでの文字で
      // 候補を絞り込むので、`cat-2.png` のように単語の区切りを挟む名前でも頭から
      // 照らせる。
      //
      // カーソルより後ろも範囲に入れる (挿入と置換で範囲を分けない)。名前の途中で
      // 選び直したときに後ろが残ると `cat.png.png` になる。言語サービスが文字列の
      // 候補に付けてくる範囲 (`replacementSpan`) と同じ扱い。
      const range = new monaco.Range(
        position.lineNumber,
        context.start + 1,
        position.lineNumber,
        context.end + 1
      );

      return loadableNames(context.loader, project).map((candidate, index) => {
        const insertText = escapeForStringLiteral(
          candidate.name,
          context.quote
        );
        return {
          label: candidate.name,
          kind: monaco.languages.CompletionItemKind.File,
          detail:
            candidate.mime === null
              ? t.completionFile
              : t.completionAsset(candidate.mime),
          insertText,
          // 絞り込みは打ってある文字 (エスケープ済みの形) と照らす。
          filterText: insertText,
          // 渡した順 (アセットが先) のまま並べる。
          sortText: String(index).padStart(4, "0"),
          range,
        };
      });
    },
  };
}
