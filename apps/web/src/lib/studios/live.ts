/**
 * スタジオのページの「いま書いています」(#534 / ADR 0090)。
 *
 * 所属者のうち、いまエディタでライブで書いている人の作品を、トップの「いま作っています」
 * (`lib/home/live-shelf.ts`) と同じ見せ方で並べる。並べるのは次のどちらかに当たる作品だけ:
 *
 * - **見ている人に見えるコレクションに出された作品** (出した作品・主催のピック)
 * - **見えるコレクションの雛形から直に派生した作品** (ADR 0058。まだ出していなくても、
 *   作者が「このお題を書いている」と自分の手で示したもの)
 *
 * スタジオと関わりの無い作品のライブは並べない — 授業のスタジオに個人の作品が並ぶのは
 * 所属者が意図していない見せ方なので、作者の行為 (出す・雛形から始める) で線を引く。
 *
 * **所属者にだけ出す。** 外に開いたスタジオで非所属者にメンバーの名前を出さないのと同じで
 * (ADR 0043)、ライブの欄は誰が所属者かを明かす。限定公開の作品はそもそもライブにならない
 * (ADR 0037 決定 5)。
 *
 * **0 件なら欄ごと出さない** (null)。「誰も書いていない」を見せない (トップの棚と同じ)。
 */

import type { SketchCard } from "../sketches/card";
import { toStudioLiveCards } from "../sketches/card";
import type { StudioRole } from "./studio";
import { listMemberLiveSketches } from "./store";

/** 並べる上限。トップの棚と同じ並び (8 / 4 / 2 列) に端数が出ない数。 */
export const STUDIO_LIVE_LIMIT = 8;

/**
 * 所属者のライブ中の作品をいくつまで引いてから絞るか。スタジオと関わりの無い作品を
 * 落とした後に上限まで残るよう、上限より多めに引く (ライブ中の作品は普段から数件)。
 */
const CANDIDATE_LIMIT = 50;

/** 絞るのに要る、見えるコレクションの形 (`StudioPageCollection` の一部)。 */
export interface LiveScopeCollection {
  readonly collection: { readonly templateSketchId: string | null };
  readonly entries: readonly { readonly sketch: { readonly id: string } }[];
}

/**
 * ライブ中の作品 (ライブの新しい順) から、見えるコレクションに関わる作品だけを残す。
 * 並びは変えず、`limit` で切る。
 */
export function pickStudioLive<
  T extends { readonly id: string; readonly forkedFromSketchId: string | null },
>(
  sketches: readonly T[],
  collections: readonly LiveScopeCollection[],
  limit: number
): T[] {
  const entryIds = new Set(
    collections.flatMap((c) => c.entries.map((entry) => entry.sketch.id))
  );
  const templateIds = new Set(
    collections.flatMap((c) =>
      c.collection.templateSketchId === null
        ? []
        : [c.collection.templateSketchId]
    )
  );
  return sketches
    .filter(
      (sketch) =>
        entryIds.has(sketch.id) ||
        (sketch.forkedFromSketchId !== null &&
          templateIds.has(sketch.forkedFromSketchId))
    )
    .slice(0, limit);
}

/**
 * 「いま書いています」に並べるカード。所属していない閲覧者には問い合わせずに null、
 * 並べる作品が無ければ null。
 *
 * `collections` はページが見ている人に合わせて絞った後のもの (`loadStudioPage`)。
 * カードは「ライブ」の表示を出せるものだけ (`card.live` — トップの棚と同じ作法)。
 */
export async function loadStudioLive(
  db: D1Database,
  studioId: string,
  role: StudioRole | null,
  collections: readonly LiveScopeCollection[],
  thumbnailOrigin: string | null
): Promise<SketchCard[] | null> {
  if (role === null) return null;
  const sketches = pickStudioLive(
    await listMemberLiveSketches(db, studioId, CANDIDATE_LIMIT),
    collections,
    STUDIO_LIVE_LIMIT
  );
  const cards = toStudioLiveCards(sketches, thumbnailOrigin).filter(
    (card) => card.live
  );
  return cards.length > 0 ? cards : null;
}
