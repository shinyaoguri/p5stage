/**
 * 凍結した作品から持ち出す新しいスケッチの名前 (ADR 0026)。
 *
 * 元の名前に「(続き)」を足す。同じ名前のままだと、作者のページで凍結した作品と
 * 見分けが付かない。系譜は付けない約束なので、名前だけが手掛かりになる。
 *
 * 上限 (`TITLE_MAX_LENGTH`) を超えるなら**元の名前の側を削る**。「(続き)」の側を削ると
 * 「続き」と読めなくなる。
 */

import { TITLE_MAX_LENGTH } from "../../lib/sketches/sketch";

const SUFFIX = " (続き)";

export function continuationTitle(title: string): string {
  const base = title.trim();
  const room = TITLE_MAX_LENGTH - SUFFIX.length;
  const trimmed = base.length > room ? base.slice(0, room).trimEnd() : base;
  return `${trimmed}${SUFFIX}`;
}
