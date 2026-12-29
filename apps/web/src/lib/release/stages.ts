import type { Environment } from "@p5stage/shared";

// ADR 1136。各機能を最初に提供する環境。段階の変更も PR で検証する。
// 本番に置くのは「スケッチを書いて共有する」部分で、ほかは Beta に置く (#1168)。段階の無い機能は、
// どの環境でも出る。
const stages = {
  // ステージの閲覧。閉じていても、作者は自分のステージを開いて取り出せる。
  stageViewing: "beta",
  stageEditing: "beta",
  // スタジオの閲覧・参加・提出 (#1172)。戻すとスタジオのすべてが止まる。
  studioParticipation: "beta",
  // スタジオの開設と主催の変更。閉じる・外す・消すは参加の側に残す。
  studioHosting: "beta",
  // ライブの視聴 (#1182)。戻すとライブのすべてが止まる (見られないライブは始められない)。
  liveViewing: "beta",
  // ライブの配信を始めること。終える・見せない操作は段階によらず残す。
  liveBroadcasting: "beta",
  // Cast の画面と上演 (#1203)。模型の閲覧 (stageViewing) とは独立。終了・暗転は段階によらず残す。
  castPerforming: "beta",
  // 英語を既定にし、日本語を `/ja/` に置くこと (#971)。戻すと、共有された `/ja/` のリンクが
  // 404 になり、何も付かない URL が日本語になる。
  englishDefault: "production",
  // 利用者が持つコレクション (#1526)。
  personalCollections: "beta",
  // フォローとお知らせ (#444 / ADR 0444)。
  followNotices: "beta",
  // エディタに本人の CSS とスクリプトを当てること (#491)。閉じている環境では `/edit` の CSP も広げない。
  editorCustomization: "beta",
  // 版に付ける作者のメモ (#1566 / ADR 1566)。
  revisionNotes: "beta",
} as const satisfies Record<string, Environment>;

export type Feature = keyof typeof stages;

export function phaseOf(feature: Feature): Environment {
  return stages[feature];
}

/** 保存されている名前が、この版の知っている機能か。 */
export function isFeature(name: string): name is Feature {
  return Object.hasOwn(stages, name);
}

/** その段階の機能を、この環境で提供しているか。 */
export function offered(
  environment: Environment | "local",
  phase: Environment
): boolean {
  switch (phase) {
    case "dev":
      return environment === "dev" || environment === "local";
    case "beta":
      return environment !== "production";
    case "production":
      return true;
    default:
      return false;
  }
}
