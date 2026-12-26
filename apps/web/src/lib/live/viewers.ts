/**
 * ライブ中の作品の閲覧者数の見せ方 (#205 第 4 段 / ADR 0037 の追記)。
 *
 * 出すのは**作品ページと作者のエディタだけ**で、一覧のカード・トップの棚には出さない
 * (ADR 0033 の決定 6 の「比較させない」— ADR 0037 の追記)。数は Durable Object が
 * チャネルの知らせ (`broadcastNotice`) に載せて即時に配る。
 *
 * **数えているのは接続で、人ではない。** 閲覧者のエンドポイントはセッションを見ない
 * ので、同じ人の複数のタブも、作者が自分の作品ページを開いたタブも 1 つずつ数える。画面の数字は
 * 「人」と読ませるが、説明 (ホバー・読み上げ) でタブごとに数えることを断る。
 */

import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";
import { MAX_SUBSCRIBERS } from "./presence";

/** 誰の画面に出すか。数え方は同じで、説明だけが違う。 */
export type ViewerAudience =
  /** 作者のエディタ。作者自身 (エディタ) は数に入らない。 */
  | "author"
  /** 作品ページ。見ている本人 (このページ) も数に入る。 */
  | "viewer";

export interface ViewerCountView {
  /** 画面に出す数字。 */
  readonly text: string;
  /** ホバーと読み上げの文面。 */
  readonly label: string;
}

/**
 * 閲覧者の数から見せ方を決める。出さないなら null。
 *
 * - **0 なら出さない。** 作者のエディタで「0」を見せ続けると、誰も来ていないことを
 *   毎回突きつける。「ライブ」の表示だけで足りる。作品ページは見ている本人が数に入る
 *   ので、0 になるのは知らせが壊れていたときだけ
 * - **1 (作品ページなら本人だけ) は出す。** 作者の画面の数と閲覧者の画面の数を同じに
 *   保つ — 作者が「1」と見ているとき、閲覧者の側も「1」
 * - **上限 (`MAX_SUBSCRIBERS`) に届いたら「1000+」。** 超えた閲覧者は繋いだ直後に
 *   断られて数えられないので、上限ちょうどは「それ以上いるかもしれない」
 */
export function viewerCountView(
  count: number | null,
  audience: ViewerAudience,
  locale: Locale = "ja"
): ViewerCountView | null {
  if (count === null || !Number.isFinite(count) || count <= 0) return null;

  const full = count >= MAX_SUBSCRIBERS;
  const text = full ? `${MAX_SUBSCRIBERS}+` : String(Math.floor(count));
  const t = sketchMessages(locale);
  const shown = full ? MAX_SUBSCRIBERS : Math.floor(count);
  const people = full ? t.viewersMany(shown) : t.viewersCount(shown);
  return { text, label: t.viewers(people, shown, audience === "viewer") };
}
