/**
 * 閲覧の場面で、作品にカメラ・マイク・MIDI を使わせる操作の文言 (#627)。
 *
 * 閲覧の場面ではこれらを最初は委譲しない (`SKETCH_VIEW_ALLOW`)。作品が使おうとして
 * 断られたら、作品の上にこの文言のボタンを出し、閲覧者が押したときだけ委譲する。
 */

import { GATED_FEATURES, type GatedFeature } from "@p5stage/shared";

import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";

/**
 * 求められた機能を、決まった順に人の言葉で並べる。2 つは「と」で、3 つは「・」で
 * つなぐ (「マイクと MIDI 機器」のように英字の前で間が空くのを避ける)。
 */
export function gatedFeatureNames(
  features: Iterable<GatedFeature>,
  locale: Locale = "ja"
): string {
  const wanted = new Set(features);
  const names = GATED_FEATURES.filter((feature) => wanted.has(feature)).map(
    (feature) => sketchMessages(locale)[feature]
  );
  if (locale === "en") {
    return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
  }
  return names.join(names.length === 2 ? "と" : "・");
}

/** ボタンの文言。例: 「この作品にカメラとマイクを使わせる」。 */
export function permissionGateLabel(
  features: Iterable<GatedFeature>,
  locale: Locale = "ja"
): string {
  return sketchMessages(locale).permission(gatedFeatureNames(features, locale));
}
