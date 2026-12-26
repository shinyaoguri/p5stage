/**
 * 作品ページの閲覧数 (#201 / ADR 0033 の決定 6)。**作者にだけ見せる。**
 *
 * HTML には数を載せない (共有キャッシュに載るので、載せれば全員に配られる)。HTML に
 * あるのは空の置き場だけで、作者だと分かったときにここが `no-store` の API から引いて
 * 埋める。作者でない人・未ログインの人では呼ばれず、置き場は隠れたまま。
 *
 * 数は日次の集計が書くので、最大 1 日遅れる。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";

const t = sketchMessages(pageLocale());

function readViews(body: unknown): number | null {
  const views = (body as { views?: unknown } | null)?.views;
  return typeof views === "number" && Number.isSafeInteger(views) && views >= 0
    ? views
    : null;
}

/** 閲覧数を引いて置き場に出す。引けなければ隠れたまま。 */
export async function showViewCount(
  host: HTMLElement,
  sketchId: string
): Promise<void> {
  let views: number | null = null;
  try {
    const response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/view`,
      { headers: { Accept: "application/json" } }
    );
    if (response.ok) views = readViews(await response.json());
  } catch {
    // 通信できないだけで閲覧を壊さない。数が出ないだけ。
  }
  if (views === null) return;

  host.textContent = t.views(views);
  host.title = t.viewsNote;
  host.hidden = false;
}
