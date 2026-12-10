/**
 * 作品の情報 (説明・タグ・ライセンス・AI の関与) を送る (Phase 5 / #85 → #541)。
 *
 * 書く画面は「作品について」ドロワー (`sketch-about-drawer.ts` — ADR 0083)。ここは画面に
 * 依らない部分 (値の形・断りの文言・送る順) だけを持つ。
 *
 * - 説明とタグは作品を見つけてもらうための情報で、置き場は D1 だけ (Gist には持たせない —
 *   ADR 0002)。説明は作品ページと検索の索引 (FTS5 — ADR 0020) に、タグは `/tags/<tag>` に効く
 * - **名前 (タイトル) はここに入れない。** 画面上部の入力欄が常に持っている (#41 の 3)
 * - **未保存の作品には書けない。** 置き場は D1 で、器ができるまで書き先が無い
 * - ライセンスは別のエンドポイントへ送るが (Gist の `LICENSE` も書き換え、派生の縛りも
 *   確かめる — #289 / ADR 0044)、作者から見れば同じ「作品について決めること」なので、
 *   「保存」1 回で両方を送る
 * - AI の関与の申告は作者の自己申告 (#458 / ADR 0071)。説明・タグと同じ PATCH で D1 へ送る
 */

import type { AiInvolvement } from "../../lib/sketches/ai-involvement";
import type { License } from "../../lib/sketches/license";
import { DESCRIPTION_MAX_LENGTH } from "../../lib/sketches/sketch";
import { TAGS_MAX_COUNT, TAG_MAX_LENGTH } from "../../lib/sketches/tags";
import type { LicenseState } from "./license-change";

/** 書けるものの説明 (保存済みの作品を開いているとき)。 */
export const RULES_NOTE = `説明は ${DESCRIPTION_MAX_LENGTH} 文字まで。タグは ${TAGS_MAX_COUNT} 個まで、1 つ ${TAG_MAX_LENGTH} 文字まで。大文字は小文字に、語の間の空白は - になります。公開している作品はタグの一覧ページに並び、説明とタグで検索できます。`;

/**
 * まだ書き先が無いときの説明。
 *
 * **ボタン自体は押せるままにする。** 押せないボタンはマウスだけの人に理由を
 * 伝えられず (操作列のボタンは `title` = 名前と決めてある — `makeToolbarButton`)、
 * 「押しても何も起きない」に見える。開いて理由を読ませる方が短い。
 */
export const UNSAVED_NOTE =
  "この作品はまだ保存されていません。説明とタグの置き場は保存した作品なので、先に保存してください。";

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
  /**
   * ライセンスを変える (#289)。**成功なら変えた後の状態、失敗なら見せる文言**を返す。
   *
   * 説明・タグとは別のエンドポイント (`PUT .../license`) へ送る。Gist にも書き、派生の縛りも
   * 確かめるエンドポイントなので、メタデータの PATCH には混ぜない (ADR 0044 の実装時の注記)。
   * 「保存」1 回で、変えたときだけこちらも呼ぶ。
   */
  onSaveLicense(license: License): Promise<LicenseState | string>;
  /** 保存前の作品が、保存したときに受け取るライセンス (設定の既定)。 */
  getDefaultLicense(): License;
}

/** 「保存」1 回で送るもの。 */
export interface SketchInfoSubmission {
  readonly info: SketchInfo;
  /** 開いたときの情報。変えたものを見分けるのに使う (AI の関与の申告)。 */
  readonly previous: SketchInfo;
  /** 選び直したライセンス。変えていなければ null (送らない)。 */
  readonly license: License | null;
}

/**
 * 「保存」の結果。`licenseState` はライセンスを変えられたときの新しい状態 (送らなかった・
 * 断られたなら null)。説明とタグが断られても、ライセンスが通っていればここに載る。
 */
export type SketchInfoSubmitResult =
  | { readonly ok: true; readonly licenseState: LicenseState | null }
  | {
      readonly ok: false;
      readonly message: string;
      readonly licenseState: LicenseState | null;
    };

/**
 * 説明・タグとライセンスを送る。**ライセンスを先に送る。**
 *
 * ライセンスは Gist へ書く分だけ断られやすい (規約への同意・GitHub に届かない) ので、
 * 断られたら説明とタグも送らずにその場で直させる。逆の順だと、説明とタグだけ書けて
 * ライセンスが断られた半端な状態を作る。
 */
export async function submitSketchInfo(
  submission: SketchInfoSubmission,
  send: Pick<SketchInfoPanelOptions, "onSave" | "onSaveLicense">
): Promise<SketchInfoSubmitResult> {
  let licenseState: LicenseState | null = null;
  if (submission.license !== null) {
    const result = await send.onSaveLicense(submission.license);
    if (typeof result === "string") {
      return { ok: false, message: result, licenseState: null };
    }
    licenseState = result;
  }

  const failure = await send.onSave(submission.info, submission.previous);
  return failure === null
    ? { ok: true, licenseState }
    : { ok: false, message: failure, licenseState };
}
