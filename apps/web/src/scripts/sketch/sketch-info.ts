/**
 * 作品の情報 (説明・タグ・AI の関与) を送る (Phase 5 / #85 → #541)。
 *
 * 書く画面は編集のドロワー (`sketch-edit-drawer.ts` — ADR 0110 決定 3)。ここは画面に
 * 依らない部分 (値の形・断りの文言・送る順) だけを持つ。
 *
 * - 説明とタグは作品を見つけてもらうための情報で、置き場は D1 だけ (Gist には持たせない —
 *   ADR 0002)。説明は作品ページと検索の索引 (FTS5 — ADR 0020) に、タグは `/tags/<tag>` に効く
 * - **名前 (タイトル) はここに入れない。** 画面上部の入力欄が常に持っている (#41 の 3)
 * - **未保存の作品には書けない。** 置き場は D1 で、器ができるまで書き先が無い (「情報」が
 *   先に保存するよう案内する)
 * - ライセンスは送らない。すべての作品が CC BY 4.0 で、選ばせない (ADR 0098)
 * - AI の関与の申告は作者の自己申告 (#458 / ADR 0071)。説明・タグと同じ PATCH で D1 へ送る
 */

import type { AiInvolvement } from "../../lib/sketches/ai-involvement";
import { DESCRIPTION_MAX_LENGTH } from "../../lib/sketches/sketch";
import { TAGS_MAX_COUNT, TAG_MAX_LENGTH } from "../../lib/sketches/tags";

/** 書けるものの説明 (保存済みの作品を開いているとき)。 */
export const RULES_NOTE = `説明は ${DESCRIPTION_MAX_LENGTH} 文字まで。タグは ${TAGS_MAX_COUNT} 個まで、1 つ ${TAG_MAX_LENGTH} 文字まで。大文字は小文字に、語の間の空白は - になります。公開している作品はタグの一覧ページに並び、説明とタグで検索できます。`;

/** 作品の情報。名前は含めない (画面上部の入力欄が持つ)。 */
export interface SketchInfo {
  readonly description: string;
  readonly tags: readonly string[];
  /** AI の関与の申告。null は「未申告」。 */
  readonly aiInvolvement: AiInvolvement | null;
}

export const EMPTY_SKETCH_INFO: SketchInfo = {
  description: "",
  tags: [],
  aiInvolvement: null,
};

/** AI の関与の欄に常に添える断り。 */
export const AI_INVOLVEMENT_NOTE =
  "作者の申告として作品ページと Gist の見出しのファイルに出ます。p5stage は確かめません。";

export interface SketchInfoPanelOptions {
  /**
   * 書き替えが確定した。**成功なら null、失敗なら見せる文言**を返す。
   *
   * 通信はページ側が持つ (`AdoptPanel` と同じ形)。ドロワーは入力を整えて結果を
   * 出し分けるだけ。
   */
  onSave(info: SketchInfo, previous: SketchInfo): Promise<string | null>;
}

/** 「保存」1 回で送るもの。 */
export interface SketchInfoSubmission {
  readonly info: SketchInfo;
  /** 開いたときの情報。変えたものを見分けるのに使う (AI の関与の申告)。 */
  readonly previous: SketchInfo;
}

/** 「保存」の結果。 */
export type SketchInfoSubmitResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

/** 説明・タグ・AI の関与を送る。 */
export async function submitSketchInfo(
  submission: SketchInfoSubmission,
  send: Pick<SketchInfoPanelOptions, "onSave">
): Promise<SketchInfoSubmitResult> {
  const failure = await send.onSave(submission.info, submission.previous);
  return failure === null ? { ok: true } : { ok: false, message: failure };
}
