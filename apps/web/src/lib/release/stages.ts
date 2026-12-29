import type { Environment } from "@p5stage/shared";

// ADR 1136。各機能を最初に提供する環境。段階の変更も PR で検証する。
// 既に本番で提供中の閲覧・制作は移行だけでは閉じない。
const stages = {
  stageViewing: "production",
  // ステージの一覧への入口 (共通ナビと、トップ・作者ページの棚) を出すこと (#1168)。
  // 閲覧とは別で、出さない環境でも一覧と共有済みのステージの URL は開ける。
  stageEntrance: "beta",
  stageEditing: "beta",
  // スタジオの閲覧・参加・提出 (#1172)。戻すとスタジオのすべてが止まる。
  studioParticipation: "production",
  // スタジオの開設と主催の変更。閉じる・外す・消すは参加の側に残す。
  studioHosting: "production",
  // ライブの視聴 (#1182)。戻すとライブのすべてが止まる (見られないライブは始められない)。
  liveViewing: "production",
  // ライブの配信を始めること。終える・見せない操作は段階によらず残す。
  liveBroadcasting: "production",
  // Cast の画面と上演 (#1203)。模型の閲覧 (stageViewing) とは独立。終了・暗転は段階によらず残す。
  castPerforming: "beta",
  // 英語を既定にし、日本語を `/ja/` に置くこと (#971)。戻すと、共有された `/ja/` のリンクが
  // 404 になり、何も付かない URL が日本語になる。
  englishDefault: "production",
  // 利用者が持つコレクション (#1526)。題と説明の通報を受けられるまで、本番には出さない。
  personalCollections: "dev",
  // フォローとお知らせ (#444 / ADR 0444)。
  followNotices: "dev",
  // エディタに本人の CSS とスクリプトを当てること (#491)。閉じている環境では `/edit` の CSP も広げない。
  editorCustomization: "dev",
  // 版に付ける作者のメモ (#1566 / ADR 1566)。
  revisionNotes: "dev",
} as const satisfies Record<string, Environment>;

export type Feature = keyof typeof stages;

export function phaseOf(feature: Feature): Environment {
  return stages[feature];
}

/** 保存されている名前が、この版の知っている機能か。 */
export function isFeature(name: string): name is Feature {
  return Object.hasOwn(stages, name);
}
