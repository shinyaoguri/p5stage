/** ステージのカードの文言 (#1311)。トップの棚・一覧・作者のページが使う。 */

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
