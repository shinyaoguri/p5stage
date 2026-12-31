/** 出力の色 (ADR 1629)。どのテーマでも、暗い会場の絵の上で見分けられる色相を番号の順に並べる。 */
const HUES = [170, 212, 40, 128, 325, 265, 14, 72];

/** `index` は 0 から数える。 */
export const outputHue = (index: number) => HUES[index % HUES.length]!;
export const outputTone = (index: number) => `hsl(${outputHue(index)} 75% 60%)`;
/** 市松のますの色。模型の塗りと同じ暗さにする。 */
export const tileTone = (index: number, bright: boolean) =>
  `hsl(${outputHue(index)} 50% ${bright ? 48 : 41}%)`;
