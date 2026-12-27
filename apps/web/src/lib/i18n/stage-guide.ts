/** 実際の会場からステージを作る手順の案内 (#1144)。 */

import { defineMessages } from "./messages";

export const stageGuideMessages = defineMessages(
  {
    title: "From a real venue",
    outputs: "Add a projector",
    points: "Add a reference point",
    solids: "Build from measurements",
    match: "Match a projector",
    check: "Check the outline",
    outputsNote:
      "Add one for each projector on site, and set its resolution. Its position can wait.",
    pointsNote:
      "Place marks you can find again, such as corners on the floor. Three on the floor and one up high work well.",
    solidsNote:
      "Build the surfaces you project on. You can reuse reference points as corners, or import a full-size GLB.",
    matchNote:
      "Move the crosshair onto real corners. Include corners at different depths, not only on one wall.",
    checkNote:
      "Project the outline and look at edges you didn't use. If they're off, measure or match again, then save.",
    count: (n: number) => String(n),
    matched: (done: number, all: number) => `${done}/${all}`,
    rough: "Not matched to the real projector yet. This position is temporary.",
    keep: "Use these values as they are",
    unmatched: (count: number) =>
      `${count} ${count === 1 ? "projector hasn't" : "projectors haven't"} been matched on site`,
  },
  {
    title: "実際の会場から作る",
    outputs: "プロジェクタを足す",
    points: "基準点を足す",
    solids: "採寸から作る",
    match: "プロジェクタを合わせる",
    check: "輪郭で確かめる",
    outputsNote:
      "会場にある台数だけ足し、解像度を合わせます。位置はまだ入れなくてかまいません。",
    pointsNote:
      "床の角など、後で見つけ直せる所に置きます。床に3点、高い所に1点が目安です。",
    solidsNote:
      "映す面を作ります。基準点を角に使えます。実寸の GLB も読み込めます。",
    matchNote:
      "十字を実物の角に合わせます。壁だけでなく、手前の箱など奥行きの違う角も使います。",
    checkNote:
      "輪郭を映し、合わせるのに使わなかった角を見ます。ずれていれば測り直すか合わせ直し、よければ保存します。",
    count: (n) => String(n),
    matched: (done, all) => `${done}/${all}`,
    rough: "まだ実物に合わせていません。今の位置は仮のものです。",
    keep: "この値のまま使う",
    unmatched: (count) => `会場で合わせていないプロジェクタ ${count} 台`,
  }
);
