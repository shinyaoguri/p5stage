/** 演目を映して確かめたか (#1113 / ADR 1113)。画面に出す記録を選び、言葉にする。 */

import type {
  CastProgram,
  Rehearsal,
  RehearsalChange,
} from "../../lib/cast/collection";
import type { castMessages } from "../../lib/i18n/cast";
import type { Locale } from "../../lib/i18n/locale";
import { formatDateTime } from "../../lib/time/date-time";

type Messages = ReturnType<typeof castMessages>;
type Rehearsed = Pick<CastProgram, "mapping" | "rehearsals">;

/**
 * 画面に出す記録。変わっていないものを先に、同じなら出力で確かめたものを先に選ぶ。マッピングを
 * 決めていない作品は、いま開いているもの (`base`) で映るので、それと比べる。
 */
export function latestRehearsal(
  { mapping, rehearsals }: Rehearsed,
  base: string | null
): Rehearsal | null {
  const compared = rehearsals.map((one): Rehearsal => {
    if (
      mapping !== null ||
      one.mapping === base ||
      one.changed.includes("mapping")
    )
      return one;
    const changed: RehearsalChange[] = [...one.changed, "mapping"];
    return { ...one, changed, adjusted: false };
  });
  return (
    compared.find(({ changed }) => changed.length === 0) ?? compared[0] ?? null
  );
}

export function rehearsalMark(one: Rehearsal | null, t: Messages): string {
  if (one === null) return t.unchecked;
  return one.changed.length === 0 ? t.checked : t.changedSince;
}

export function rehearsalDetail(
  one: Rehearsal | null,
  t: Messages,
  locale: Locale
): string {
  if (one === null) return t.unchecked;
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return [
    t.checkedAt(one.place, formatDateTime(one.at, timeZone, locale)),
    one.changed.length > 0
      ? t.changes(
          one.changed.map(t.changeName).join(locale === "en" ? ", " : "・")
        )
      : "",
    one.adjusted ? t.adjustedSince : "",
  ]
    .filter(Boolean)
    .join(" ");
}
