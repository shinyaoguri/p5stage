/**
 * Monaco の画面の文言のうち、よく使う検索欄を日本語にする (#1295)。
 *
 * `monaco-editor` は翻訳を同梱していない。文言を番号で引く表 (`_VSCODE_NLS_MESSAGES`) だけは
 * 見に行くので、訳した番号だけを置く。無い番号は英語のまま。表は **Monaco のモジュールの評価より
 * 先に**置く (monaco.ts の最初の import)。
 *
 * 番号は Monaco の版で変わる。ずれは `test/monaco-messages.test.ts` が落とす。
 */

import { pageLocale } from "../ui/page-locale";

/** 番号 → Monaco の英語と、日本語。英語は番号のずれを見つけるために持つ。 */
export const MONACO_MESSAGES: Readonly<
  Record<number, { readonly en: string; readonly ja: string }>
> = {
  2: { en: "Match Case", ja: "大文字と小文字を区別" },
  3: { en: "Match Whole Word", ja: "単語単位" },
  4: { en: "Use Regular Expression", ja: "正規表現" },
  6: { en: "Preserve Case", ja: "大文字と小文字を保つ" },
  1025: { en: "Find / Replace", ja: "検索と置換" },
  1026: { en: "Find", ja: "検索" },
  1027: { en: "Find", ja: "検索" },
  1028: { en: "Previous Match", ja: "前へ" },
  1029: { en: "Next Match", ja: "次へ" },
  1030: { en: "Find in Selection", ja: "選択した範囲を検索" },
  1031: { en: "Close", ja: "閉じる" },
  1032: { en: "Replace", ja: "置換" },
  1033: { en: "Replace", ja: "置換" },
  1034: { en: "Replace", ja: "置換" },
  1035: { en: "Replace All", ja: "すべて置換" },
  1036: { en: "Toggle Replace", ja: "置換を開閉" },
  1038: { en: "{0} of {1}", ja: "{0} / {1}" },
  1039: { en: "No results", ja: "見つかりません" },
};

if (pageLocale() === "ja") {
  const messages: string[] = [];
  for (const [index, { ja }] of Object.entries(MONACO_MESSAGES)) {
    messages[Number(index)] = ja;
  }
  Object.assign(globalThis, { _VSCODE_NLS_MESSAGES: messages });
}
