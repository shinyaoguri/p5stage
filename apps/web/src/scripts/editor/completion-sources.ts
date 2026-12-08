/**
 * 自前の補完を Monaco へ登録する入口 (Issue #104 の段階 3)。
 *
 * p5 の API の補完は言語サービスが型定義から出す (ADR 0021)。ここを通るのは
 * **言語サービスが知りようのない候補** — 作品が持つファイルの名前 (JavaScript の
 * 読み込み関数・index.html の `src` / `href` — Issue #220) や、p5 が呼ぶ
 * 関数の骨組み (Issue #194) — と、**言語サービスの候補を、アダプタが名乗らない
 * 起動の文字で出す経路** (文字列リテラルの型の引数を引用符で — Issue #221) で、
 * `registerCompletionItemProvider` を呼ぶのはこのファイルだけにする。
 *
 * 候補の出どころ (供給元) を足すときは、`CompletionSource` を 1 つ書いて
 * code-editor.ts の一覧に並べる。登録と破棄はここがまとめて受け持つ。
 *
 * 供給元ごとに Monaco のプロバイダを 1 つずつ登録する (1 つに束ねない)。Monaco は
 * 起動の文字を**プロバイダ単位**で見て、その文字を名乗ったプロバイダにだけ訊く。
 * 束ねると、引用符で起きる供給元の巻き添えで、他の供給元まで文字列の中で呼ばれる。
 */

import { monaco } from "./monaco";

/** 補完の候補の出どころ 1 つ。 */
export interface CompletionSource {
  /** 働く言語 (Monaco の言語 ID)。 */
  readonly language: string;
  /**
   * 打つと候補を出しに行く文字。
   *
   * 無ければ、Monaco が自分で訊きに来たとき (単語を打っている途中・Ctrl+Space)
   * にだけ答える。
   */
  readonly triggerCharacters?: readonly string[];
  /**
   * その位置に出す候補。出すものが無ければ空の配列。
   *
   * **起動の文字を打つたびに呼ばれる**ので、出すかどうかの判定は軽く保つ。
   * 言語サービスに訊く供給元 (Issue #221) は非同期で答えてよい。
   *
   * @param context どう起動されたか (起動の文字か・Ctrl+Space か)。他のプロバイダと
   *   同じ候補を出す供給元は、起動の仕方で答えるかを分けて二重に並ぶのを避ける
   */
  provide(
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    context: monaco.languages.CompletionContext
  ):
    | monaco.languages.CompletionItem[]
    | Promise<monaco.languages.CompletionItem[]>;
}

/** 供給元をまとめて登録する。返り値を破棄すると全部外れる。 */
export function registerCompletionSources(
  sources: readonly CompletionSource[]
): monaco.IDisposable {
  const registrations = sources.map((source) =>
    monaco.languages.registerCompletionItemProvider(source.language, {
      triggerCharacters: [...(source.triggerCharacters ?? [])],
      provideCompletionItems: async (model, position, context) => ({
        suggestions: await source.provide(model, position, context),
      }),
    })
  );

  return {
    dispose: () => {
      for (const registration of registrations) registration.dispose();
    },
  };
}
