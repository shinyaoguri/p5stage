/**
 * スタジオの既定のライセンスと、作品を出すときの知らせ (#291 / ADR 0044 の決定 6)。
 *
 * D1 にも DOM にも触らない純関数。作品を出す欄 (スタジオページ) と、後から足す
 * エディタから出す導線 (#277) が同じ判断をするよう、ここに集める。
 *
 * 主催が持つのは「既定」だけ。作品のライセンスを決めるのは作者で、ここは知らせ方を
 * 決めるだけ — 変えるかどうかは作者がその場で選ぶ (変えずに出してもよい)。
 */

import type { License } from "../sketches/license";

/**
 * 作品を出す欄に出す知らせ。
 *
 * - `none` スタジオに既定が無い。何も言わない
 * - `matches` 作品のライセンスが既定と同じ
 * - `differs` 違い、既定に変えられる。変えるボタンを出す
 * - `locked` 違い、派生の縛り (決定 4) で既定に変えられない。`sketch` が null なら
 *   未指定に固定 (親の作者が選ぶまで)
 * - `unspecified` 未指定で、選べる先がある。既定を初期値にして選ぶよう促す (決定 5・6)
 */
export type StudioLicenseAdvice =
  | { readonly kind: "none" }
  | { readonly kind: "matches"; readonly studio: License }
  | {
      readonly kind: "differs";
      readonly studio: License;
      readonly sketch: License;
    }
  | {
      readonly kind: "locked";
      readonly studio: License;
      readonly sketch: License | null;
    }
  | {
      readonly kind: "unspecified";
      readonly studio: License;
      readonly options: readonly License[];
      readonly initial: License;
    };

/**
 * スタジオの既定 (`studioLicense`)・作品の今のライセンス (`sketchLicense`、未指定は null)・
 * 作品が今変えられる範囲 (`options` — `licenseOptions(...).options`、空なら未指定に固定)
 * から、出す欄で何を知らせるかを決める。
 *
 * 派生の縛りが既定より先に立つ: 既定が `options` に無ければ、違っていても「変える」は
 * 出さない。未指定の作品の初期値は、既定を選べれば既定、選べなければ選べる先の先頭。
 */
export function studioLicenseAdvice(
  studioLicense: License | null,
  sketchLicense: License | null,
  options: readonly License[]
): StudioLicenseAdvice {
  if (studioLicense === null) return { kind: "none" };

  if (sketchLicense === null) {
    const [first] = options;
    if (first === undefined) {
      return { kind: "locked", studio: studioLicense, sketch: null };
    }
    return {
      kind: "unspecified",
      studio: studioLicense,
      options,
      initial: options.includes(studioLicense) ? studioLicense : first,
    };
  }

  if (sketchLicense === studioLicense) {
    return { kind: "matches", studio: studioLicense };
  }
  return options.includes(studioLicense)
    ? { kind: "differs", studio: studioLicense, sketch: sketchLicense }
    : { kind: "locked", studio: studioLicense, sketch: sketchLicense };
}
