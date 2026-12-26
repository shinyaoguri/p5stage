/**
 * index.html の `src` / `href` に、作品のファイル名・アセット名を候補として出す
 * (Issue #220)。
 *
 * 判定と絞り込みは html-reference-completion.ts (Monaco に触れない純ロジック)。ここは
 * その結果を Monaco の候補の形に直すだけで、候補の形は読み込み関数の補完
 * (loader-completion-source.ts) と揃える。
 *
 * Monaco の HTML 言語サービスも引用符を起動の文字にしているが、`src` / `href` の値には
 * 候補を出さない (値の一覧を持つのは `type` や `rel` などの決まった値の属性だけで、
 * パスの補完はファイルを読む手段を渡していないので働かない)。念のため、こちらの候補は
 * 先頭に並べる。
 */

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import type { CompletionSource } from "./completion-sources";
import {
  ATTRIBUTE_QUOTES,
  htmlReferenceContext,
  htmlReferenceNames,
} from "./html-reference-completion";
import type { LoaderProject } from "./loader-completion";
import { monaco } from "./monaco";

const t = editorMessages(pageLocale());

/**
 * @param projectFor そのモデルが属する作品の今の姿。属していなければ null。
 *   **候補を出すたびに訊く** (コピーを持たない) ので、アセットの追加・削除も
 *   ファイルの追加・改名も、次に候補を出すときにはもう映っている
 */
export function htmlReferenceCompletionSource(
  projectFor: (model: monaco.editor.ITextModel) => LoaderProject | null
): CompletionSource {
  return {
    language: "html",
    triggerCharacters: ATTRIBUTE_QUOTES,
    provide(model, position) {
      // 引用符を打つたびに呼ばれる。行を読むだけで済む判定を先にして、
      // 関係の無い属性ではマニフェストに触らない。
      const line = model.getLineContent(position.lineNumber);
      const cursor = position.column - 1;
      const context = htmlReferenceContext(
        line.slice(0, cursor),
        line.slice(cursor)
      );
      if (context === null) return [];

      const project = projectFor(model);
      if (project === null) return [];

      // 値の中身を丸ごと置き換える (カーソルより後ろも含める)。名前の途中で
      // 選び直したときに後ろが残ると `cat.png.png` になる。
      const range = new monaco.Range(
        position.lineNumber,
        context.start + 1,
        position.lineNumber,
        context.end + 1
      );

      return htmlReferenceNames(context.target, context.quote, project).map(
        (candidate, index) => ({
          label: candidate.name,
          kind: monaco.languages.CompletionItemKind.File,
          detail:
            candidate.mime === null
              ? t.completionFile
              : t.completionAsset(candidate.mime),
          // 開いている引用符を含む名前は出していないので、そのまま書ける。
          insertText: candidate.name,
          // 渡した順 (アセットが先) のまま、HTML 言語サービスの候補より先に並べる。
          sortText: `0${String(index).padStart(4, "0")}`,
          range,
        })
      );
    },
  };
}
