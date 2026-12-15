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
 * コレクションの「作業中を見せ合う」で自動で立った回 (#859 / ADR 0131 決定 8) は、**見せ合う
 * コレクションに関わる作品だけ**を並べる。作品を見せ合わないコレクションにも出していても、
 * そちらの線では作業中を見せない (`live-tie.ts` の `seesStudioLive` と同じ線)。
 *
 * **所属者にだけ出す。** 外に開いたスタジオで非所属者にメンバーの名前を出さないのと同じで
 * (ADR 0043)、ライブの欄は誰が所属者かを明かす。限定公開の作品は、スタジオの所属者にだけ
 * 見せるライブ (ADR 0131) のときだけ並ぶ。
 *
 * **0 件なら欄ごと出さない** (null)。「誰も書いていない」を見せない (トップの棚と同じ)。
 */

import type { SketchCard } from "../sketches/card";
import { toStudioLiveCards } from "../sketches/card";
import type { SketchWithOwner } from "../sketches/sketch";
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
  readonly collection: {
    readonly templateSketchId: string | null;
    /** 「作業中を見せ合う」コレクションか (#859)。 */
    readonly shareWork: boolean;
  };
  readonly entries: readonly { readonly sketch: { readonly id: string } }[];
}

/** 絞るのに要る作品の形。 */
export interface LiveScopeSketch {
  readonly id: string;
  readonly forkedFromSketchId: string | null;
  readonly liveSince: number | null;
  readonly studioLiveSince: number | null;
  readonly studioLiveAuto: boolean;
}

/** コレクションのどれかに関わる作品か (出された・雛形から直に派生した)。 */
function relatesTo(
  sketch: LiveScopeSketch,
  collections: readonly LiveScopeCollection[]
): boolean {
  return collections.some(
    (c) =>
      c.entries.some((entry) => entry.sketch.id === sketch.id) ||
      (sketch.forkedFromSketchId !== null &&
        c.collection.templateSketchId === sketch.forkedFromSketchId)
  );
}

/**
 * ライブ中の作品 (ライブの新しい順) から、見えるコレクションに関わる作品だけを残す。
 * 自動で立ったスタジオのライブ (公開のライブではない回) は、見せ合うコレクションに関わる作品だけ。
 * 並びは変えず、`limit` で切る。
 */
export function pickStudioLive<T extends LiveScopeSketch>(
  sketches: readonly T[],
  collections: readonly LiveScopeCollection[],
  limit: number
): T[] {
  const sharing = collections.filter((c) => c.collection.shareWork);
  return sketches
    .filter((sketch) =>
      relatesTo(
        sketch,
        sketch.liveSince === null &&
          sketch.studioLiveSince !== null &&
          sketch.studioLiveAuto
          ? sharing
          : collections
      )
    )
    .slice(0, limit);
}

/**
 * 所属者のライブ中の作品の候補 (ライブの新しい順)。「いま書いています」の棚とコレクションの
 * 作業中のタイル (#917) が同じ候補から選ぶ (`pickStudioLive`)。所属していない閲覧者には
 * 問い合わせずに空を返す — ライブの欄は誰が所属者かを明かすので、非所属者には出さない。
 */
export async function listStudioLiveCandidates(
  db: D1Database,
  studioId: string,
  role: StudioRole | null
): Promise<SketchWithOwner[]> {
  if (role === null) return [];
  return listMemberLiveSketches(db, studioId, CANDIDATE_LIMIT);
}

/**
 * 「いま書いています」に並べるカード。並べる作品が無ければ null。
 *
 * `collections` はページが見ている人に合わせて絞った後のもの (`loadStudioPage`)。
 * カードは「ライブ」の表示を出せるものだけ (`card.live` — トップの棚と同じ作法)。
 */
export function studioLiveShelf(
  candidates: readonly SketchWithOwner[],
  collections: readonly LiveScopeCollection[],
  thumbnailOrigin: string | null
): SketchCard[] | null {
  const sketches = pickStudioLive(candidates, collections, STUDIO_LIVE_LIMIT);
  const cards = toStudioLiveCards(sketches, thumbnailOrigin).filter(
    (card) => card.live
  );
  return cards.length > 0 ? cards : null;
}

/**
 * 「いま書いています」に並べるカード。所属していない閲覧者には問い合わせずに null、
 * 並べる作品が無ければ null。
 */
export async function loadStudioLive(
  db: D1Database,
  studioId: string,
  role: StudioRole | null,
  collections: readonly LiveScopeCollection[],
  thumbnailOrigin: string | null
): Promise<SketchCard[] | null> {
  if (role === null) return null;
  return studioLiveShelf(
    await listStudioLiveCandidates(db, studioId, role),
    collections,
    thumbnailOrigin
  );
}
