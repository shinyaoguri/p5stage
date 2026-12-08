/**
 * 文字列リテラルの型を持つ引数の候補を、引用符を打った時点で出す (Issue #221)。
 *
 * 判定と絞り込みは string-literal-completion.ts (Monaco に触れない純ロジック)。
 * ここは言語サービスに訊いて、その結果を Monaco の候補の形に直すだけ。
 *
 * **Ctrl+Space では答えない。** そのときは Monaco の TypeScript アダプタ自身が
 * 同じ言語サービスに訊いて同じ候補を出すので、こちらも答えると二重に並ぶ。
 * こちらが受け持つのは、アダプタが名乗らない起動の文字 (引用符) で呼ばれたときだけ。
 *
 * 読み込み関数のアセット名の補完 (loader-completion-source.ts) と同じ起動の文字を
 * 名乗るので、同じ文字列の中で出方が揃う。両者が同じ文字列で候補を出すことは無い
 * (読み込み関数の第 1 引数は `string | Request` で、リテラルの候補が無い)。
 */

import type { CompletionSource } from "./completion-sources";
import {
  STRING_QUOTES,
  escapeForStringLiteral,
  stringContentAt,
} from "./loader-completion";
import { getJavaScriptWorker, monaco } from "./monaco";
import {
  stringLiteralCandidates,
  type LanguageServiceEntry,
} from "./string-literal-completion";

export function stringLiteralCompletionSource(): CompletionSource {
  return {
    language: "javascript",
    triggerCharacters: STRING_QUOTES,
    async provide(model, position, context) {
      if (
        context.triggerKind !==
        monaco.languages.CompletionTriggerKind.TriggerCharacter
      ) {
        return [];
      }

      // 引用符を打つたびに呼ばれる。閉じの引用符ではワーカーへ問い合わせない。
      const line = model.getLineContent(position.lineNumber);
      const cursor = position.column - 1;
      const content = stringContentAt(
        line.slice(0, cursor),
        line.slice(cursor)
      );
      if (content === null) return [];

      // 置き換える範囲は**ワーカーへ訊く前に**、今の行から決める (読み込み関数の
      // 補完と同じ範囲)。答えに付く `replacementSpan` はワーカーが読んだ時点の中身で
      // 測られていて、打つのが速いと訊いた時点より伸びている。Monaco は範囲を訊いた
      // 時点の位置からの差で覚えるので、伸びた分だけ閉じの引用符と後ろを消す。
      const range = new monaco.Range(
        position.lineNumber,
        content.start + 1,
        position.lineNumber,
        content.end + 1
      );

      const resource = model.uri;
      const offset = model.getOffsetAt(position);
      const worker = await (await getJavaScriptWorker())(resource);
      if (model.isDisposed()) return [];
      // 型は `any` (アダプタの宣言のまま)。使う分だけを型で受ける。
      const info = (await worker.getCompletionsAtPosition(
        resource.toString(),
        offset
      )) as { entries?: LanguageServiceEntry[] } | undefined;
      if (model.isDisposed()) return [];

      return stringLiteralCandidates(info?.entries).map((candidate) => {
        const insertText = escapeForStringLiteral(
          candidate.name,
          content.quote
        );
        return {
          label: candidate.name,
          kind: monaco.languages.CompletionItemKind.Value,
          insertText,
          filterText: insertText,
          sortText: candidate.sortText,
          range,
        };
      });
    },
  };
}
