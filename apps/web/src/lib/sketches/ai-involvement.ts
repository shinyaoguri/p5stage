/**
 * 作品への AI の関与の度合い (#458 / ADR 0071)。
 *
 * **作者の自己申告**で、p5stage は検証も自動判定もしない。判定を誤ったときに作者を
 * 嘘つき扱いすることになるため。D1 にも DOM にも触らない純ロジックで、サーバ (保存・
 * Gist のタイトルファイル) と画面 (作品の情報・作品ページ) が同じ言葉を使うようここに集める。
 */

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

interface AiInvolvementInfo {
  /** 画面と Gist に出す短い名前。 */
  readonly label: string;
  /** どういうときに選ぶか。選ぶ画面と、作品ページの説明 (title 属性) に添える。 */
  readonly description: string;
}

const AI_INVOLVEMENT_INFO: Readonly<Record<AiInvolvement, AiInvolvementInfo>> =
  {
    human: {
      label: "人間のみ",
      description: "AI を使っていない",
    },
    assisted: {
      label: "補助",
      description:
        "補完・質問・デバッグに AI を使った。設計とコードの大半は人間が書いた",
    },
    collaborative: {
      label: "共作",
      description: "AI がコードの相当部分を書き、人間が選び直し・手直しした",
    },
    mostly_ai: {
      label: "主に AI",
      description: "人間は指示と取捨選択をした。コードはほぼ AI が書いた",
    },
  };

/** 未申告のときに出す名前。 */
export const AI_INVOLVEMENT_UNDECLARED_LABEL = "未申告";

/** 短い名前 (`補助` など)。 */
export function aiInvolvementLabel(value: AiInvolvement): string {
  return AI_INVOLVEMENT_INFO[value].label;
}

/** どういうときに選ぶか。 */
export function aiInvolvementDescription(value: AiInvolvement): string {
  return AI_INVOLVEMENT_INFO[value].description;
}

/**
 * Gist のタイトルファイルに足す 1 行 (決定 2)。未申告なら null (行を書かない)。
 *
 * 「作者の申告」と添えるのは、Gist を p5stage の外で読む人にも、p5stage が確かめた
 * 値ではないことが伝わるようにするため。
 */
export function aiInvolvementTitleLine(
  value: AiInvolvement | null
): string | null {
  if (value === null) return null;
  return `AI の関与: ${aiInvolvementLabel(value)} (作者の申告)`;
}
