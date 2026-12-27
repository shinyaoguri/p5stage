/**
 * 作品の情報 (説明・タグ・AI の関与) を送る (Phase 5 / #85 → #541)。
 *
 * 書く画面は編集のドロワー (`sketch-edit-drawer.ts` — ADR 0110 決定 3)。ここは画面に
 * 依らない部分 (値の形) だけを持つ。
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
import type { SaveResult } from "../autosave/save-request";

/** 作品の情報。名前は含めない (画面上部の入力欄が持つ)。 */
export interface SketchInfo {
  readonly description: string;
  readonly tags: readonly string[];
  /** AI の関与の申告。null は「未申告」。 */
  readonly aiInvolvement: AiInvolvement | null;
  /** 派生の「何を変えたか」(#1386)。派生でない作品は null。 */
  readonly remixNote: string | null;
}

export const EMPTY_SKETCH_INFO: SketchInfo = {
  description: "",
  tags: [],
  aiInvolvement: null,
  remixNote: null,
};

export interface SketchInfoPanelOptions {
  /**
   * 変えたものを送る。通信はページ側が持ち、送り先の作品は呼ばれた時点のもの。ドロワーは
   * 入力を整えて、状態を出し分けるだけ。
   */
  onSave(changed: Partial<SketchInfo>): Promise<SaveResult>;
}
