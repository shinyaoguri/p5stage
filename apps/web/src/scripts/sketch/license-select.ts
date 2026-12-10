/**
 * ライセンスの select に選択肢を並べる (#395)。
 *
 * 設定・作品について・派生のダイアログ・スタジオの出す欄が、同じ名前
 * (`licenseOptionLabel`) と同じ並び (`licenseOptionGroups` — 前に出す 3 つと「その他」) で
 * 出すよう、組み方をここに 1 つ置く。何を並べるか (範囲) は呼ぶ側が決める。
 */

import {
  licenseOptionGroups,
  licenseOptionLabel,
  OTHER_LICENSES_LABEL,
  type License,
} from "../../lib/sketches/license";

/** ライセンス 1 つ分の `<option>`。 */
export function licenseOption(
  license: License,
  selected = false
): HTMLOptionElement {
  return new Option(licenseOptionLabel(license), license, false, selected);
}

/**
 * `licenses` を select の末尾へ足す。前に出すものはそのまま、残りは「その他」の
 * `<optgroup>` にまとめる。
 *
 * 片側しか無い (縛りで 1 つに固定されたなど) ときは見出しを付けない — 1 つだけの
 * 選択肢に「その他」と付くと、ほかに本命があるように読める。
 */
export function appendLicenseOptions(
  select: HTMLSelectElement,
  licenses: readonly License[],
  selected: License | null = null
): void {
  const { primary, other } = licenseOptionGroups(licenses);
  for (const license of primary) {
    select.appendChild(licenseOption(license, license === selected));
  }
  if (other.length === 0) return;

  const host =
    primary.length === 0 ? select : document.createElement("optgroup");
  if (host instanceof HTMLOptGroupElement) {
    host.label = OTHER_LICENSES_LABEL;
    select.appendChild(host);
  }
  for (const license of other) {
    host.appendChild(licenseOption(license, license === selected));
  }
}
