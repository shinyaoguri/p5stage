/**
 * コレクションの「作業中を見せ合う」(#859 / ADR 0131 の段階 2) の知らせの文。
 *
 * 設定がオンのコレクションに結び付いた作品 (出した作品・雛形から直に派生した作品) は、
 * 作者がエディタで開いている間、作者が「ライブを始める」を選ばなくてもスタジオの所属者に
 * 見える。作者に知られないまま見せることにならないよう、**文はここ 1 か所に置き**、
 * 参加の画面・スタジオのページの「参加する」欄・コレクションの見出し・出すダイアログ・
 * エディタで同じことを言う (Gist の一括取得の告知 — ADR 0087 の `gist-clone.ts` と同じ作法)。
 *
 * 後から設定をオンにしたときの押し出しの通知は作らない。見える瞬間 (エディタの帯) と
 * コレクションの見出しで知らせる (ADR 0131 決定 11)。
 */

import type { Localized } from "@p5stage/shared";

/** コレクションの見出しに添える 1 行 (設定がオンのコレクション)。 */
export const SHARE_WORK_COLLECTION_LINE: Localized = {
  en: "Shares work in progress: members see a sketch while its author has it open in the editor",
  ja: "作業中を見せ合います (作者がエディタで開いている間、所属者に見えます)",
};

/** 参加の画面の告知 (設定がオンのコレクションがあるスタジオ)。 */
export const SHARE_WORK_JOIN_NOTICE: Localized = {
  en: "Some collections here share work in progress. While you have a submitted sketch, or a remix of the starter, open in the editor, members see its saves and images of its screen. You can pause it.",
  ja: "作業中を見せ合うコレクションがあります。出した作品と雛形から始めた作品は、エディタで開いている間、保存した版と画面の画像が所属者に見えます。その回だけ止めることもできます。",
};

/** 出すダイアログの告知 (設定がオンのコレクションへ出すとき)。 */
export const SHARE_WORK_SUBMIT_NOTICE: Localized = {
  en: "This collection shares work in progress. While you have this sketch open in the editor, members see its saves and images of its screen. You can pause it from Share.",
  ja: "このコレクションは作業中を見せ合います。この作品をエディタで開いている間、保存した版と画面の画像が所属者に見えます (「共有」からその回だけ止められます)。",
};
