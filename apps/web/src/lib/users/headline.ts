/**
 * プロフィールの見出しに置く作品 (#493 / ADR 0073 決定 4)。
 *
 * 作者が自分の作品を 1 つ選び、プロフィールの見出しに動くサムネイル (ADR 0042。無ければ
 * 静止画) を置く。**プロフィールの上では作品のコードを実行しない** (要件 5.1) ので、ここが
 * 決めるのは「どの作品を出すか」までで、何を出すか (静止画・動画の URL) はカードと同じ
 * 組み立て (`lib/sketches/card.ts`) に任せる。
 *
 * 出すかどうかは読むときに決める (2026-12-11 の #493 の決定):
 *
 * - **誰でも開ける公開作品だけ出す** (`openPublicSketch`)。限定公開・凍結・運営の処分の作品は
 *   出さず、ふつうの見出しに戻す。**選んだことは覚えておき**、公開に戻れば元どおり出る
 * - 雛形のまま (`listing_hold`) でも、作者が選んだのなら出す (一覧の条件ではなく開けるかで見る)
 * - 作品を消したら、選んだことも消す (`deleteSketch` — `lib/sketches/store.ts`)
 *
 * 選べるのも同じ条件の自分の作品だけ。他人の作品・限定公開の作品は選べない (他人の作品で
 * 自分の見出しを飾らせない。限定公開の ID を共有キャッシュに載るページへ出さない)。
 */

import { type SketchCard, toSketchCards } from "../sketches/card";
import { isSketchId } from "../sketches/id";
import { openPublicSketch } from "../sketches/listed";
import type { SketchWithOwner } from "../sketches/sketch";
import {
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "../sketches/store";

/** 見出しの作品として出せる (誰でも開ける公開作品)。sketches の別名は `s`。 */
const OPEN_PUBLIC_SKETCH = openPublicSketch("s");

/** 選ぶ欄に並べる候補の上限。新しい順に切る。 */
export const HEADLINE_CANDIDATE_LIMIT = 200;

/** 選ぶ欄の候補 1 つ。 */
export interface HeadlineCandidate {
  readonly id: string;
  readonly title: string;
}

/** 本人に見せる、いまの選択。 */
export interface HeadlineChoice {
  /** 選んでいる作品の ID。選んでいなければ null。 */
  readonly sketchId: string | null;
  /**
   * いま見出しに出せているか。選んでいても、限定公開・凍結・運営の処分なら false
   * (本人にだけ「出せていない」と言う)。選んでいなければ false。
   */
  readonly shown: boolean;
}

/** 選ぶ要求の本文が読めない。 */
export class HeadlineInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeadlineInputError";
  }
}

/**
 * 選ぶ要求の本文 `{ sketchId }` を読む。`null` は「置かない」。
 *
 * ID は作品 ID の形だけを通す (形の違う値を D1 まで持って行かない)。空文字も断る —
 * 「置かない」は null で言う。
 */
export function parseHeadlineBody(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HeadlineInputError("本文はオブジェクトで指定してください");
  }
  if (!("sketchId" in body)) {
    throw new HeadlineInputError("sketchId を指定してください");
  }
  const value = (body as { sketchId: unknown }).sketchId;
  if (value === null) return null;
  if (typeof value !== "string" || !isSketchId(value)) {
    throw new HeadlineInputError("作品 ID の形が違います");
  }
  return value;
}

/**
 * プロフィールの見出しに出す作品。選んでいない・いま出せない・本人の作品でなければ null。
 *
 * 持ち主の条件 (`s.owner_id = u.id`) も読むときに掛ける。選ぶときに確かめていても、
 * ここで出すものは誰でも見るページに載るので、もう一度縛る。
 */
export async function getProfileHeadline(
  db: D1Database,
  userId: number
): Promise<SketchWithOwner | null> {
  const row = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM users u
         JOIN sketches s ON s.id = u.headline_sketch_id AND s.owner_id = u.id
        WHERE u.id = ? AND ${OPEN_PUBLIC_SKETCH}`
    )
    .bind(userId)
    .first<SketchWithOwnerRow>();
  return row === null ? null : toSketchWithOwner(row);
}

/** 本人に見せる、いまの選択と出せているか。 */
export async function getHeadlineChoice(
  db: D1Database,
  userId: number
): Promise<HeadlineChoice> {
  const row = await db
    .prepare(
      `SELECT u.headline_sketch_id AS sketch_id,
              EXISTS (
                SELECT 1 FROM sketches s
                 WHERE s.id = u.headline_sketch_id AND s.owner_id = u.id
                   AND ${OPEN_PUBLIC_SKETCH}
              ) AS shown
         FROM users u
        WHERE u.id = ?`
    )
    .bind(userId)
    .first<{ sketch_id: string | null; shown: number }>();
  if (row === null) return { sketchId: null, shown: false };
  return { sketchId: row.sketch_id, shown: row.shown === 1 };
}

/** 選ぶ欄の候補。本人の、誰でも開ける公開作品を新しい順に。 */
export async function listHeadlineCandidates(
  db: D1Database,
  userId: number
): Promise<HeadlineCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id AS id, s.title AS title
         FROM sketches s
        WHERE s.owner_id = ? AND ${OPEN_PUBLIC_SKETCH}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(userId, HEADLINE_CANDIDATE_LIMIT)
    .all<{ id: string; title: string }>();
  return results.map((row) => ({ id: row.id, title: row.title }));
}

/**
 * 見出しの作品を選ぶ・外す。`sketchId` が null なら外す。
 *
 * 選べるのは本人の、誰でも開ける公開作品だけ。そうでなければ何も書かずに false を返す
 * (他人の作品・限定公開・無い ID を区別しない)。
 */
export async function setProfileHeadline(
  db: D1Database,
  userId: number,
  sketchId: string | null
): Promise<boolean> {
  if (sketchId === null) {
    const result = await db
      .prepare(`UPDATE users SET headline_sketch_id = NULL WHERE id = ?`)
      .bind(userId)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }
  const result = await db
    .prepare(
      `UPDATE users SET headline_sketch_id = ?1
        WHERE id = ?2
          AND EXISTS (
            SELECT 1 FROM sketches s
             WHERE s.id = ?1 AND s.owner_id = ?2 AND ${OPEN_PUBLIC_SKETCH}
          )`
    )
    .bind(sketchId, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/**
 * 見出しの帯に要る値。プロフィールの HTML と、選び直したときの API の応答が同じものを使う。
 */
export interface HeadlineView {
  readonly title: string;
  /** 作品ページ。 */
  readonly href: string;
  /** 静止画 (動画の poster)。 */
  readonly stillUrl: string;
  /** 動くサムネイル。撮れていなければ null で、静止画だけを出す。 */
  readonly motionUrl: string | null;
}

/**
 * カードを見出しの帯の値に直す。静止画が無ければ null (帯を出さず、ふつうの見出しにする)。
 *
 * サムネイルの選び方 (作品の顔の 1 枚・動画は静止画があるときだけ) はカードと同じ
 * (`toSketchCards`) に任せ、ここでは何も決め直さない。
 */
export function toHeadlineView(
  card: SketchCard | undefined
): HeadlineView | null {
  if (card === undefined || card.href === null || card.thumbnailUrl === null) {
    return null;
  }
  return {
    title: card.title,
    href: card.href,
    stillUrl: card.thumbnailUrl,
    motionUrl: card.motionUrl,
  };
}

/**
 * プロフィールの見出しの帯の値を引く。出す作品が無ければ null。
 *
 * `thumbnailOrigin` はサムネイルの配信オリジン (`assetsOrigin()`)。カードと同じく、
 * 未設定の環境では静止画が引けないので帯を出さない。
 */
export async function loadHeadlineView(
  db: D1Database,
  userId: number,
  thumbnailOrigin: string | null,
  showLive: boolean
): Promise<HeadlineView | null> {
  const sketch = await getProfileHeadline(db, userId);
  if (sketch === null) return null;
  return toHeadlineView(toSketchCards([sketch], thumbnailOrigin, showLive)[0]);
}
