/** ステージに映すサンプルの映像の名前 (#1633)。ステージのページ・エディタ・Cast で同じ名前にする。 */
import type { StageSample } from "../stages/samples";
import { defineMessages } from "./messages";

type Names = Record<StageSample, string>;

export const stageSampleMessages = defineMessages(
  {
    label: "Sample picture",
    outputs: "Output colors",
    bars: "Color bars",
    rings: "Rings",
    flow: "Flowing colors",
    sweep: "Sweeping light",
    sparks: "Falling sparks",
  } satisfies Names & { label: string },
  {
    label: "サンプルの映像",
    outputs: "出力の色",
    bars: "色の帯",
    rings: "波紋",
    flow: "流れる色",
    sweep: "走る光",
    sparks: "降る光",
  }
);
