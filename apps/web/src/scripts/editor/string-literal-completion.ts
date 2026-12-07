/**
 * 文字列リテラルの型を持つ引数の候補を、引用符を打った時点で出すための読み取り
 * (Issue #221)。
 *
 * p5 の型定義には、引数が文字列リテラルの並びになっている関数がある
 * (`textAlign("left" | "center" | "right")`、`createCanvas(w, h, "webgl")` など)。
 * 言語サービスはこれらの候補を返せるが、Monaco の TypeScript アダプタが名乗る起動の
 * 文字は `.` だけで、文字列の中の自動の候補 (`quickSuggestions.strings`) も既定でオフ。
 * そのままでは Ctrl+Space を押すまで出ない。
 *
 * `quickSuggestions.strings` をオンにすると、あらゆる文字列で単語の候補が出うる
 * (`text("Hello")` の入力を邪魔する)。代わりに、引用符を起動の文字にした供給元から
 * 言語サービスに訊き、**文字列リテラルの型から来た候補だけ**を返す。
 *
 * ここにあるのは副作用の無い絞り込みだけで、Monaco には触れない (候補として登録する
 * のは string-literal-completion-source.ts)。いつ訊くか・どこを置き換えるかは、
 * 読み込み関数の補完と同じ `stringContentAt` (loader-completion.ts) で決める。
 */

/** 言語サービスが返す候補 1 件 (TypeScript の `CompletionEntry` のうち使う分)。 */
export interface LanguageServiceEntry {
  readonly name: string;
  /** TypeScript の `ScriptElementKind`。 */
  readonly kind: string;
  readonly sortText: string;
}

/** 候補として出すもの 1 件。 */
export interface StringLiteralCandidate {
  /** 文字列の中身 (引用符を含まない)。 */
  readonly name: string;
  /** 言語サービスが付けた並び順。 */
  readonly sortText: string;
}

/**
 * 文字列リテラルの型から来た候補の種別 (`ScriptElementKind.string`)。
 *
 * 文字列の中で言語サービスが返すのは、ほかにパス (`import "./` の `script` /
 * `directory`) と、要素アクセスやオブジェクトのキー (`obj["` の `property` など)。
 * どちらも Issue #221 の範囲の外なので落とす (Ctrl+Space では今どおり出る)。
 */
const STRING_LITERAL_KIND = "string";

/**
 * 言語サービスの答えから、文字列リテラルの型の候補だけを残す。
 *
 * 答えに付く置き換える範囲 (`replacementSpan`) は使わない。ワーカーが読んだ時点の
 * 中身から測られていて、訊いた時点より伸びていることがある (呼び出し側が行から決める)。
 */
export function stringLiteralCandidates(
  entries: readonly LanguageServiceEntry[] | undefined
): StringLiteralCandidate[] {
  return (entries ?? [])
    .filter((entry) => entry.kind === STRING_LITERAL_KIND)
    .map((entry) => ({ name: entry.name, sortText: entry.sortText }));
}
