/**
 * 作品の明るさの粗い写し (#1276 / ADR 1276)。
 *
 * 本体は作品の画素を読めない (別オリジン) ので、ランナーが実行面を縮めて明るさだけを答える。
 * 1 マス 1 バイトで、左上から行ごとに並ぶ。色も形も戻せない粗さにする。
 */
export const LUMA_COLUMNS = 160;
export const LUMA_ROWS = 90;
export const LUMA_CELLS = LUMA_COLUMNS * LUMA_ROWS;

/** 相対輝度 (0〜1) を 1 バイトにする。暗い側を細かく刻む。 */
export const encodeLuma = (luminance: number): number =>
  Math.round(Math.sqrt(luminance) * 255);

export const decodeLuma = (byte: number): number => (byte / 255) ** 2;
