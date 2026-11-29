/**
 * 管理者の許可リスト (ADR 0025)。
 *
 * `ADMIN_GITHUB_IDS` はカンマ区切りの GitHub 数値 ID。login ではなく ID なのは、
 * login が改名で変わり、空いた名前を他人が取れるため。
 *
 * **読めないものは黙って捨て、誰にも開かない側へ倒す。** 値の書き間違いで
 * 管理画面が全員に開く、という壊れ方をさせない。
 */

/** 10 進の正の整数だけを ID と認める (先頭の 0・符号・小数・指数表記は不可)。 */
const ID_PATTERN = /^[1-9][0-9]*$/;

export function parseAdminIds(raw: string | undefined): ReadonlySet<number> {
  const ids = new Set<number>();
  if (raw === undefined) return ids;

  for (const part of raw.split(",")) {
    const text = part.trim();
    if (!ID_PATTERN.test(text)) continue;
    const id = Number(text);
    if (Number.isSafeInteger(id)) ids.add(id);
  }
  return ids;
}
