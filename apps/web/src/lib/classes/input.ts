/**
 * クラス (#207) の作成・編集で外から来る値の検証。
 *
 * D1 にも DOM にも触らない。作品の検証 (`lib/sketches/sketch.ts`) と同じく、
 * **貼り付けで混ざりがちな揺れは直し、直せないものだけを断る**。断る文言は
 * 利用者にそのまま見せる。
 */

import { SKETCH_PARAM } from "../sketches/content";
import { isSketchId } from "../sketches/id";
import type { ClassInput, CollectionInput } from "./class";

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
  const record = asObject(body);

  const title = oneLine(record.title, "タイトル", CLASS_TITLE_MAX_LENGTH);
  if (title === "") {
    throw new ClassInputError("タイトルを入れてください");
  }

  const term = oneLine(record.term, "学期", CLASS_TERM_MAX_LENGTH);

  const description = multiLine(record.description);

  return { title, term, description };
}

/** 説明の値。改行を残す (ADR 0035 の決定 6)。 */
function multiLine(value: unknown): string {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new ClassInputError("説明は文字列で指定してください");
  }
  // 改行の揺れ (CRLF) だけ揃え、前後の空白を落とす。
  const description = (value ?? "").replace(/\r\n?/g, "\n").trim();
  if (description.length > CLASS_DESCRIPTION_MAX_LENGTH) {
    throw new ClassInputError(
      `説明は ${CLASS_DESCRIPTION_MAX_LENGTH} 文字以内にしてください`
    );
  }
  return description;
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ClassInputError("本文はオブジェクトで指定してください");
  }
  return body as Record<string, unknown>;
}

/**
 * 締切として受け付ける最後の時刻 (9999-12-31T23:59:59.999Z)。
 *
 * これより先は `Date` で描けても `<input type="datetime-local">` が扱えない
 * (年が 5 桁になる)。描けない締切を保存させない。
 */
export const DEADLINE_MAX = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/**
 * コレクションの作成・編集の本文を読む。
 *
 * - タイトルは必須 (学生の画面で「どの課題か」を見分ける唯一の手掛かり)
 * - 説明はクラスの説明と同じ扱い (改行を残す)
 * - 締切 `deadlineAt` はエポックミリ秒か null (締切なし)。**時刻帯の解釈はブラウザが
 *   済ませてから送る** — `datetime-local` の値は時刻帯を持たないので、サーバで読むと
 *   サーバの時刻帯にずれる (`deadline.ts`)
 * - 準備中 `draft` は真偽値 (省略は false = 学生に見せる)
 */
export function parseCollectionInput(body: unknown): CollectionInput {
  const record = asObject(body);

  const title = oneLine(record.title, "タイトル", CLASS_TITLE_MAX_LENGTH);
  if (title === "") {
    throw new ClassInputError("タイトルを入れてください");
  }

  const description = multiLine(record.description);

  const rawDeadline = record.deadlineAt;
  let deadlineAt: number | null = null;
  if (rawDeadline !== undefined && rawDeadline !== null) {
    if (
      typeof rawDeadline !== "number" ||
      !Number.isSafeInteger(rawDeadline) ||
      rawDeadline < 0 ||
      rawDeadline > DEADLINE_MAX
    ) {
      throw new ClassInputError("締切の日時が読めません");
    }
    deadlineAt = rawDeadline;
  }

  const rawDraft = record.draft;
  if (rawDraft !== undefined && typeof rawDraft !== "boolean") {
    throw new ClassInputError("準備中は true か false で指定してください");
  }

  return { title, description, deadlineAt, draft: rawDraft === true };
}

/**
 * 教員が「例」として置く作品の指定を読む。作品 ID を返す。
 *
 * 作品 ID そのものか、このサイトの作品の URL (作品ページ `/@login/<id>`・恒久リンク
 * `/s/<id>`・エディタ `/edit?sketch=<id>`。過去の版 `?rev=` 付きも可) を受ける。
 * 教員はコミュニティの作品のページを開いて URL を貼るのが自然なため。
 *
 * **別のオリジンの URL は断る**。同じ形のパスを持つ他所の URL から ID を拾うと、
 * 教員の意図と違う作品を置いてしまう。`origin` はこのサイトのオリジン。
 */
export function parseSketchReference(value: unknown, origin: string): string {
  const unreadable = new ClassInputError(
    "作品の URL か ID を入れてください (このサイトの作品ページの URL)"
  );
  if (typeof value !== "string") throw unreadable;
  const trimmed = value.trim();
  if (isSketchId(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed, origin);
  } catch {
    throw unreadable;
  }
  if (url.origin !== new URL(origin).origin) {
    throw new ClassInputError("このサイトの作品の URL を入れてください");
  }

  const segments = url.pathname.split("/").filter((part) => part !== "");
  let candidate: string | null = null;
  if (url.pathname === "/edit") {
    candidate = url.searchParams.get(SKETCH_PARAM);
  } else if (
    segments.length === 2 &&
    (segments[0] === "s" || segments[0]?.startsWith("@"))
  ) {
    candidate = decodeURIComponent(segments[1] ?? "");
  }
  if (candidate === null || !isSketchId(candidate)) throw unreadable;
  return candidate;
}
