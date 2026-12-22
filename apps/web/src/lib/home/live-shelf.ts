/**
 * トップページの「いま作っています」の棚 (#205 / ADR 0037 の第 3 段)。
 *
 * ライブ中の公開作品を、ライブが始まったのが新しい順にカードへ直す。
 *
 * **0 件なら棚ごと出さない** (null を返す)。空の棚や「いまは誰もいません」の文で、
 * 入口に「誰もいない」ことを見せない — 新着の棚 (0 件なら案内の文を出す) とは
 * 扱いが違う。出すかどうかをここで決めて、ページ (`index.astro`) は null かどうかを
 * 見るだけにする。並列に走る E2E は他の spec がライブ中の作品を作るので
 * 「0 件」を作れず、この条件は単体テスト (`live-sketches.test.ts`) が固定する。
 *
 * HTML はトップの共有キャッシュ (`s-maxage=60`) に載るので、棚の出入りは最大 60 秒
 * 遅れる (失効の遅れ 90〜150 秒と同じ桁として受け入れる — ADR 0037 の追記)。
 * 開いたままのトップでは、終わったライブの印を一覧のスクリプトが後から外す
 * (カードは抜かない — `scripts/ui/live-marks.ts` / #428)。
 */

import { toSketchCards, type SketchCard } from "../sketches/card";
import { listLiveSketches } from "../sketches/store";

/**
 * 棚に並べるカード。ライブ中の作品が無ければ null (棚を出さない)。
 *
 * 並べるのは**「ライブ」の表示を出せるカードだけ** (`card.live`)。問い合わせ
 * (`listLiveSketches`) も同じ条件で絞っているので本来は同じ結果だが、「ライブ」の棚に
 * その表示の無いカードが混じらないよう、出す側でも線を引く (`showsLiveMark` と同じ作法)。
 */
export async function loadLiveShelf(
  db: D1Database,
  limit: number,
  thumbnailOrigin: string | null
): Promise<SketchCard[] | null> {
  const sketches = await listLiveSketches(db, limit);
  // 見せてよくない相手には、呼ぶ側が棚ごと引かない (#1182)。
  const cards = toSketchCards(sketches, thumbnailOrigin, true).filter(
    (card) => card.live
  );
  return cards.length > 0 ? cards : null;
}
