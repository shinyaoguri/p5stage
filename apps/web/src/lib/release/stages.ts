import type { Environment } from "@p5stage/shared";

// ADR 1136。各機能を最初に提供する環境。段階の変更も PR で検証する。
// 既に本番で提供中の閲覧・制作は移行だけでは閉じない。
const stages = {
  stageViewing: "production",
  stageEditing: "production",
} as const satisfies Record<string, Environment>;

export function phaseOf(feature: keyof typeof stages): Environment {
  return stages[feature];
}
