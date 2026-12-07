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
 * ここにあるのは副作用の無い判定だけで、Monaco には触れない (候補として登録するのは
 * string-literal-completion-source.ts)。
 */

import { findOpenString } from "./loader-completion";

/** 置き換える範囲 (モデルの先頭から数えた文字の位置と長さ)。 */
export interface TextSpan {
  readonly start: number;
  readonly length: number;
}

/** 言語サービスが返す候補 1 件 (TypeScript の `CompletionEntry` のうち使う分)。 */
export interface LanguageServiceEntry {
  readonly name: string;
  /** TypeScript の `ScriptElementKind`。 */
  readonly kind: string;
  readonly sortText: string;
  readonly replacementSpan?: TextSpan;
}

/** 候補として出すもの 1 件。 */
export interface StringLiteralCandidate {
  /** 文字列の中身 (引用符を含まない)。 */
  readonly name: string;
  /** 言語サービスが付けた並び順。 */
  readonly sortText: string;
  /** 言語サービスが付けた置き換える範囲。無ければ打ちかけの単語を置き換える。 */
  readonly replacementSpan: TextSpan | undefined;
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
 * カーソルの手前 (その行だけ) を読んで、言語サービスに訊く価値があるか。
 *
 * 引用符は文字列を**閉じる**ときにも打つ。開いたままの文字列の中にいなければ
 * 候補は出ないので、ワーカーへの往復を省く。式を含むテンプレートは、中身が
 * リテラルではなく組み立てた値なので訊かない (読み込み関数の補完と同じ扱い)。
 */
export function shouldAskLanguageService(before: string): boolean {
  const open = findOpenString(before);
  if (open === null) return false;
  return !(open.quote === "`" && before.slice(open.start).includes("${"));
}

/** 言語サービスの答えから、文字列リテラルの型の候補だけを残す。 */
export function stringLiteralCandidates(
  entries: readonly LanguageServiceEntry[] | undefined
): StringLiteralCandidate[] {
  return (entries ?? [])
    .filter((entry) => entry.kind === STRING_LITERAL_KIND)
    .map((entry) => ({
      name: entry.name,
      sortText: entry.sortText,
      replacementSpan: entry.replacementSpan,
    }));
}
