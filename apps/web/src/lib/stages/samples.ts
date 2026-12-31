/**
 * 作品を映す前の会場に出す、サンプルの映像 (#1633 / ADR 1629)。並びの番号を、塗りの計算 (`output-pattern.ts`)
 * がそのまま使う。先頭は、どの出力がどこに映るかを色と番号で見せる柄。
 */
export const STAGE_SAMPLES = [
  { id: "outputs", moves: false },
  { id: "bars", moves: false },
  { id: "rings", moves: true },
  { id: "flow", moves: true },
  { id: "sweep", moves: true },
  { id: "sparks", moves: true },
] as const satisfies readonly { id: string; moves: boolean }[];

export type StageSample = (typeof STAGE_SAMPLES)[number]["id"];

/** 知らない名前は、先頭の柄にする。 */
export const sampleIndex = (id: string) =>
  Math.max(
    0,
    STAGE_SAMPLES.findIndex((sample) => sample.id === id)
  );
