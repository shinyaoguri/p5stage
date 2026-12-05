/**
 * クラス (#207) の作成・編集で外から来る値の検証。
 *
 * D1 にも DOM にも触らない。作品の検証 (`lib/sketches/sketch.ts`) と同じく、
 * **貼り付けで混ざりがちな揺れは直し、直せないものだけを断る**。断る文言は
 * 利用者にそのまま見せる。
 */

import type { ClassInput } from "./class";

/** タイトルの上限。一覧の 1 行に収まる程度。作品のタイトルと揃える。 */
export const CLASS_TITLE_MAX_LENGTH = 100;

/** 学期の上限。「2026 前期」「Spring 2027」程度の短い書き込みを想定する。 */
export const CLASS_TERM_MAX_LENGTH = 50;

/** 説明の上限。作品の説明と揃える。 */
export const CLASS_DESCRIPTION_MAX_LENGTH = 2000;

/** 入力が受け付けられなかった理由。利用者に見せる文言にする。 */
export class ClassInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClassInputError";
  }
}

/** 1 行の値。改行は空白に潰す (弾かずに直す)。 */
function oneLine(value: unknown, label: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ClassInputError(`${label}は文字列で指定してください`);
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length > max) {
    throw new ClassInputError(`${label}は ${max} 文字以内にしてください`);
  }
  return collapsed;
}

/**
 * クラスの作成・編集の本文を読む。
 *
 * - タイトルは必須。作品と違って既定の名前を付けない — 学生の一覧に「無題のクラス」が
 *   並んでも、どの授業か見分けられない
 * - 学期は 1 行の自由記述 (空でよい)
 * - 説明は改行を残す (ADR 0035 の決定 6 — プレーンテキストで改行だけ保つ)
 */
export function parseClassInput(body: unknown): ClassInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ClassInputError("本文はオブジェクトで指定してください");
  }
  const record = body as Record<string, unknown>;

  const title = oneLine(record.title, "タイトル", CLASS_TITLE_MAX_LENGTH);
  if (title === "") {
    throw new ClassInputError("タイトルを入れてください");
  }

  const term = oneLine(record.term, "学期", CLASS_TERM_MAX_LENGTH);

  const rawDescription = record.description;
  if (
    rawDescription !== undefined &&
    rawDescription !== null &&
    typeof rawDescription !== "string"
  ) {
    throw new ClassInputError("説明は文字列で指定してください");
  }
  // 改行の揺れ (CRLF) だけ揃え、前後の空白を落とす。
  const description = (rawDescription ?? "").replace(/\r\n?/g, "\n").trim();
  if (description.length > CLASS_DESCRIPTION_MAX_LENGTH) {
    throw new ClassInputError(
      `説明は ${CLASS_DESCRIPTION_MAX_LENGTH} 文字以内にしてください`
    );
  }

  return { title, term, description };
}
