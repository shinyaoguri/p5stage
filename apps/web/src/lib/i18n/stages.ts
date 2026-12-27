/** ステージのカード (#1311) と、一覧・ページ (#1314) の文言。編集画面は `stage-editor.ts`。 */

import { defineMessages } from "./messages";

export const stageCardMessages = defineMessages(
  {
    outputs: (count: number) =>
      `${count} ${count === 1 ? "output" : "outputs"}`,
    faces: (count: number) =>
      `${count} ${count === 1 ? "surface" : "surfaces"}`,
    missingModels: (count: number) => `${count} GLB`,
    betaOnly: "Open in Beta",
  },
  {
    outputs: (count) => `出力 ${count} 台`,
    faces: (count) => `投影面 ${count} 面`,
    missingModels: (count) => `GLB ${count} 点`,
    betaOnly: "Beta で開けます",
  }
);

export const stagePageMessages = defineMessages(
  {
    stages: "Stages",
    create: "Start from scratch",
    createVenue: "Start from a real venue",
    shown: "Stages to show",
    all: "All",
    mine: "My public stages",
    none: "No public stages yet.",
    back: "Back to stages",
    more: "More stages",
    you: " (you)",
    openBeta: "Open in Beta",
    diagram: (name: string) => `Output layout of ${name}`,
    view: "View",
    viewAll: "Whole",
    viewAudience: "Audience",
    viewTop: "Top",
    numbers: "Numbers are outputs",
    loadingModels: "Loading GLB models…",
    largeModels: "Large GLB models are shown as positions only.",
    failedModels:
      "GLB models that couldn't be loaded are shown as positions only.",
    revision: (visibility: string, version: number) =>
      `${visibility} · revision ${version}`,
    edit: "Edit",
    copy: "Make a copy",
    cast: "Open in Cast",
    notFound: "Stage not found",
    notFoundNote: "Stage not found.",
    // 編集画面を開けないとき
    editorTitle: "Stage editor",
    unavailable: "You can't create or edit stages here.",
    openDetail: "Open the stage page",
    login: "Log in to create and edit stages.",
    ownerOnly: "Only the owner can edit this stage.",
    copyToMine: "Copy it to my stages",
    // 手元に保存
    download: "Download",
    downloadOnly: "You can't edit here, but you can download the saved model.",
    settingsFile: "Model settings (JSON)",
    modelFile: (name: string) => `${name} (GLB)`,
    modelExample: "Display stand (GLB)",
  },
  {
    stages: "ステージ",
    create: "自由に作る",
    createVenue: "実際の会場から作る",
    shown: "表示するステージ",
    all: "すべて",
    mine: "自分の公開ステージ",
    none: "公開されたステージはありません。",
    back: "一覧に戻る",
    more: "次のステージを見る",
    you: "（自分）",
    openBeta: "Beta で開く",
    diagram: (name) => `${name} の出力配置`,
    view: "視点",
    viewAll: "全体",
    viewAudience: "客席から",
    viewTop: "上から",
    numbers: "番号は出力",
    loadingModels: "GLB を読み込んでいます。",
    largeModels: "大きな GLB は位置のみを示しています。",
    failedModels: "読み込めなかった GLB は位置のみを示しています。",
    revision: (visibility, version) => `${visibility} · 版 ${version}`,
    edit: "編集する",
    copy: "複製する",
    cast: "Cast で開く",
    notFound: "ステージが見つかりません",
    notFoundNote: "ステージが見つかりません。",
    editorTitle: "ステージエディタ",
    unavailable: "この環境ではステージを作成・編集できません。",
    openDetail: "ステージの詳細を開く",
    login: "ログインするとステージを作成・編集できます。",
    ownerOnly: "持ち主だけが編集できます。",
    copyToMine: "自分のステージに複製する",
    download: "手元に保存",
    downloadOnly:
      "この環境では編集できません。保存済みの模型をダウンロードできます。",
    settingsFile: "模型の設定（JSON）",
    modelFile: (name) => `${name}（GLB）`,
    modelExample: "展示台（GLB）",
  }
);
