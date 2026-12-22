/**
 * 作品をフォークしてよいかの判断 (Phase 4-3 / ADR 0018)。
 *
 * GitHub 側でするのは**相手を問わず新しい Gist の作成** (#445)。以前は他人の Gist を
 * fork API で写していたが、そうすると派生させた人の Gist に GitHub が元の Gist への
 * リンク (`Forked from`) を付け、閲覧者に他人の Gist の場所が渡る。
 *
 * D1 にも GitHub にも触らない純ロジック。取得と
 * 書き込みは API ルートの担当。
 */

import {
  MAX_FILE_COUNT,
  MAX_USER_FILE_COUNT,
  validateSketchFiles,
  type SketchFiles,
} from "@p5stage/shared";

import { checkManifest } from "../assets/manifest-check";
import {
  isVisibility,
  normalizeTitle,
  SketchInputError,
  type Visibility,
} from "./sketch";

/** ダイアログで選んだ値と、その時点で見えていた派生元の公開範囲 (#975)。 */
export interface ForkInput {
  readonly title: string;
  readonly visibility: Visibility;
  readonly sourceVisibility: Visibility;
}

/** 本文を送らない従来の呼び出しでは、今までどおり親の値を引き継ぐ。 */
export function parseForkInput(
  body: unknown,
  parent: Pick<ForkInput, "title" | "visibility">
): ForkInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new SketchInputError("本文が不正です");
  }
  const title = "title" in body ? body.title : parent.title;
  if (typeof title !== "string" || title.trim() === "") {
    throw new SketchInputError("作品名を入力してください");
  }
  const visibility = "visibility" in body ? body.visibility : parent.visibility;
  const sourceVisibility =
    "sourceVisibility" in body ? body.sourceVisibility : parent.visibility;
  if (!isVisibility(visibility) || !isVisibility(sourceVisibility)) {
    throw new SketchInputError("公開範囲の指定が不正です");
  }
  return { title: normalizeTitle(title), visibility, sourceVisibility };
}

/** 判断に要る、GitHub から読んだ**親の** Gist の姿。 */
export interface ForkSource {
  readonly files: SketchFiles;
  /** 中身を読めなかったファイル名 (`GistContent.truncated`)。 */
  readonly truncated: readonly string[];
  /** 一覧に載りきらないファイルがあるか (`GistContent.fileListIncomplete`)。 */
  readonly fileListIncomplete: boolean;
}

/**
 * 断る理由。呼び出し側は**種類で HTTP に移す** (文言で分岐させない)。
 *
 * - `incomplete` 中身を全部は読めなかった (1MB 超・テキストでない・300 ファイルを超える)
 * - `invalid_files` スケッチとして成り立たないファイル構成
 * - `invalid_manifest` assets.json が読めない・アセットとコードの名前がぶつかる
 * - `unknown_asset` 実体の無いアセットを参照している。**ここでは返さない** —
 *   台帳 (D1) にしか無い事実なので判定は呼び出し側。理由 → HTTP の対応表を
 *   1 か所に保つために種類だけ置いてある
 */
export type ForkRejectionReason =
  "incomplete" | "invalid_files" | "invalid_manifest" | "unknown_asset";

export type ForkDecision =
  | {
      readonly kind: "accept";
      /**
       * 参照している実体 (重複なし)。**所有の確認と計上は呼び出し側**。
       *
       * フォークはここで**他人の blob を自分に計上する**唯一の経路になる
       * (ADR 0003 の「持ち込んだ時点で満額計上する」)。
       */
      readonly digests: readonly string[];
    }
  | {
      readonly kind: "reject";
      readonly reason: ForkRejectionReason;
      readonly message: string;
    };

/**
 * フォークしてよいかを決める。
 *
 * **中身を全部読めていない Gist は断る** (ADR 0012 決定 3 と同じ理由)。GitHub 側は
 * 読めないファイルも複製するが、こちらは中身を持っていないので、配信用のコピーが
 * 欠けた姿で作られ、フォーク先の次の保存でそのファイルだけが消える。
 *
 * **アセットの一覧も保存経路と同じ厳しさで見る。** 読めないまま受け入れると、
 * 次の保存が必ず断られる作品が残る。実体があるかまでは見られない (台帳が要る)
 * ので、確かめる相手の sha256 を `digests` に出して呼び出し側へ渡す。
 */
export function planSketchFork(source: ForkSource): ForkDecision {
  // 載った 300 に `LICENSE` とタイトルファイルが含まれると、下のファイル数の検査は通ってしまう (#1192)。
  if (source.fileListIncomplete) {
    return {
      kind: "reject",
      reason: "incomplete",
      message: `元の Gist のファイルが ${MAX_FILE_COUNT} を超えていて全部は読み込めないため、この作品は派生させられません`,
    };
  }
  if (source.truncated.length > 0) {
    return {
      kind: "reject",
      reason: "incomplete",
      message: `読み込めないファイル (1MB を超えるか、テキストでないもの) があるため、この作品は派生させられません: ${source.truncated.join(", ")}`,
    };
  }

  const errors = validateSketchFiles(source.files);
  if (errors.length > 0) {
    return {
      kind: "reject",
      reason: "invalid_files",
      message: `元の作品をそのまま複製できません: ${errors.join(" / ")}`,
    };
  }

  // `LICENSE` の 1 ファイル分を空ける (保存のエンドポイントと同じ上限 — #289)。
  // 300 ファイルの Gist を受け入れると、p5stage が `LICENSE` を足した時点で
  // Gist API の読み出し (300 まで) からあふれる。
  const count = Object.keys(source.files).length;
  if (count > MAX_USER_FILE_COUNT) {
    return {
      kind: "reject",
      reason: "invalid_files",
      message: `元の作品をそのまま複製できません: ファイル数が上限 (${MAX_USER_FILE_COUNT}) を超えています: ${count}`,
    };
  }

  const manifest = checkManifest(source.files);
  if (manifest.kind === "invalid") {
    return {
      kind: "reject",
      reason: "invalid_manifest",
      message: `元の作品のアセット一覧が読めません: ${manifest.message}`,
    };
  }

  return {
    kind: "accept",
    digests: manifest.kind === "ok" ? manifest.digests : [],
  };
}
