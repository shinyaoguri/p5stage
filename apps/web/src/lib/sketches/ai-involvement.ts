/**
 * 作品への AI の関与の度合い (#458 / ADR 0071)。
 *
 * **作者の自己申告**で、p5stage は検証も自動判定もしない。判定を誤ったときに作者を
 * 嘘つき扱いすることになるため。D1 にも DOM にも触らない純ロジックで、サーバ (保存・
 * Gist のタイトルファイル) と画面 (作品の情報・作品ページ) が同じ言葉を使うようここに集める。
 */

import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";

/**
 * 選べる段階。D1 には識別子で持つ (`sketches.ai_involvement` の CHECK と同じ並び —
 * migrations/0035)。どれも選んでいない状態 (NULL) が「未申告」。
 */
export const AI_INVOLVEMENTS = [
  "human",
  "assisted",
  "collaborative",
  "mostly_ai",
] as const;

export type AiInvolvement = (typeof AI_INVOLVEMENTS)[number];

export function isAiInvolvement(value: unknown): value is AiInvolvement {
  return (
    typeof value === "string" &&
    AI_INVOLVEMENTS.includes(value as AiInvolvement)
  );
}

/** 段階ごとの、短い名前 (画面と Gist に出す) と、どういうときに選ぶか。 */
const AI_INVOLVEMENT_MESSAGES = {
  human: { label: "aiHuman", description: "aiHumanNote" },
  assisted: { label: "aiAssisted", description: "aiAssistedNote" },
  collaborative: {
    label: "aiCollaborative",
    description: "aiCollaborativeNote",
  },
  mostly_ai: { label: "aiMostly", description: "aiMostlyNote" },
} as const satisfies Record<
  AiInvolvement,
  { label: string; description: string }
>;

/** 短い名前 (`補助` など)。 */
export function aiInvolvementLabel(
  value: AiInvolvement,
  locale: Locale
): string {
  return sketchMessages(locale)[AI_INVOLVEMENT_MESSAGES[value].label];
}

/** どういうときに選ぶか。 */
export function aiInvolvementDescription(
  value: AiInvolvement,
  locale: Locale
): string {
  return sketchMessages(locale)[AI_INVOLVEMENT_MESSAGES[value].description];
}

/**
 * Gist のタイトルファイルに足す 1 行 (決定 2)。未申告なら null (行を書かない)。
 *
 * 「作者の申告」と添えるのは、Gist を p5stage の外で読む人にも、p5stage が確かめた
 * 値ではないことが伝わるようにするため。読む人の言語は分からないので、両方の言語で書く。
 */
export function aiInvolvementTitleLine(
  value: AiInvolvement | null
): string | null {
  if (value === null) return null;
  return (
    `AI use: ${aiInvolvementLabel(value, "en")} (stated by the author)` +
    // eslint-disable-next-line p5stage/both-languages -- 上の英語と続けて、両方の言語を 1 行に書く
    ` / AI の関与: ${aiInvolvementLabel(value, "ja")} (作者の申告)`
  );
}
