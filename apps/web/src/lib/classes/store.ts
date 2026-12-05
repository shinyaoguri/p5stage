/**
 * クラス (#207) の読み書き (D1)。表は `migrations/0018_classes.sql`。
 *
 * 書き方は `lib/sketches/store.ts` に倣う。**更新系は権限を SQL の条件に含める** —
 * 「引いてから呼び出し側で立場を比べる」形にすると、比べ忘れた口が 1 つでもあれば
 * 他人のクラスを書き換えられてしまう。教員だけの操作は `class_members` に teacher の
 * 行があることを、提出は所属していて閉じていないことを、文の中で確かめる。
 * 何を誰に許すかの規則そのものは `access.ts` が正本で、ここの条件はその守りの最後の線。
 *
 * 「見つからない」と「権限が無い」は区別せず false / null を返す。区別すると、
 * 非所属者がクラスの存在を ID から確かめられてしまう。
 */

import {
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "../sketches/store";
import type { SketchWithOwner } from "../sketches/sketch";
import { isLate, visibleCollections } from "./access";
import type {
  Class,
  ClassCollection,
  ClassInput,
  ClassMember,
  ClassRole,
  ClassSubmission,
  CollectionInput,
  SubmissionKind,
} from "./class";
import { generateClassId, generateInviteToken } from "./id";

interface ClassRow {
  readonly id: string;
  readonly owner_id: number;
  readonly title: string;
  readonly description: string;
  readonly term: string;
  readonly archived_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface CollectionRow {
  readonly id: string;
  readonly class_id: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  readonly deadline_at: number | null;
  readonly draft: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface MemberRow {
  readonly user_id: number;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly role: string;
  readonly joined_at: number;
}

interface SubmissionRow extends SketchWithOwnerRow {
  readonly sub_collection_id: string;
  readonly sub_submitted_by: number;
  readonly sub_submitted_at: number;
  readonly sub_submitted_revision: string;
  readonly sub_kind: string;
}

/** 招待の鍵は含めない (`Class` の約束 — class.ts)。 */
const CLASS_COLUMNS =
  "k.id, k.owner_id, k.title, k.description, k.term, k.archived_at, k.created_at, k.updated_at";

const COLLECTION_COLUMNS =
  "id, class_id, title, description, position, deadline_at, draft, created_at, updated_at";

/**
 * 「? の利用者が ? のクラスの教員である」。bind は (classId, userId) の順。
 * 教員だけの更新系はどれもこれを WHERE に入れる。
 */
const IS_TEACHER = `EXISTS (
  SELECT 1 FROM class_members tm
   WHERE tm.class_id = ? AND tm.user_id = ? AND tm.role = 'teacher')`;

function toClass(row: ClassRow): Class {
  return {
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    description: row.description,
    term: row.term,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toCollection(row: CollectionRow): ClassCollection {
  return {
    id: row.id,
    classId: row.class_id,
    title: row.title,
    description: row.description,
    position: row.position,
    deadlineAt: row.deadline_at,
    draft: row.draft === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMember(row: MemberRow): ClassMember {
  return {
    userId: row.user_id,
    login: row.login,
    avatarUrl: row.avatar_url,
    // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
    role: row.role as ClassRole,
    joinedAt: row.joined_at,
  };
}

// --- クラスと所属 ---------------------------------------------------------

/**
 * クラスを作る。作った人は teacher として所属する。
 *
 * 2 文を 1 度の `batch()` (トランザクション) にまとめる。途中で落ちて
 * **教員のいないクラス**が残ると、誰も管理できない器になる。
 */
export async function createClass(
  db: D1Database,
  ownerId: number,
  input: ClassInput,
  now: number
): Promise<{ readonly class: Class; readonly inviteToken: string }> {
  const id = generateClassId();
  const inviteToken = generateInviteToken();

  await db.batch([
    db
      .prepare(
        `INSERT INTO classes
           (id, owner_id, title, description, term, invite_token, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .bind(
        id,
        ownerId,
        input.title,
        input.description,
        input.term,
        inviteToken,
        now,
        now
      ),
    db
      .prepare(
        `INSERT INTO class_members (class_id, user_id, role, joined_at)
         VALUES (?, ?, 'teacher', ?)`
      )
      .bind(id, ownerId, now),
  ]);

  return {
    class: {
      id,
      ownerId,
      title: input.title,
      description: input.description,
      term: input.term,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    inviteToken,
  };
}

/** そのクラスでの立場。所属していなければ (未ログインも) null。 */
export async function getMembershipRole(
  db: D1Database,
  classId: string,
  userId: number | null
): Promise<ClassRole | null> {
  if (userId === null) return null;
  const row = await db
    .prepare(
      `SELECT role FROM class_members WHERE class_id = ? AND user_id = ?`
    )
    .bind(classId, userId)
    .first<{ role: string }>();

  return row === null ? null : (row.role as ClassRole);
}

/** 招待ページ (`/c/[id]/join/[token]`) に出す、参加先のクラス。 */
export interface InviteTarget {
  readonly class: Class;
  /** 作った人の login。「誰の授業か」を参加の前に確かめられるように出す。 */
  readonly ownerLogin: string;
}

/**
 * 招待の鍵が合うクラスを引く。合わなければ (再発行で古くなった鍵も) null。
 *
 * 参加はさせない (`joinByInviteToken` の役目)。鍵を知っている人は参加できるので、
 * 見せるのはその人がどのみち見られるものの一部 — タイトル・学期・作った人だけ。
 */
export async function getInviteTarget(
  db: D1Database,
  classId: string,
  inviteToken: string
): Promise<InviteTarget | null> {
  const row = await db
    .prepare(
      `SELECT ${CLASS_COLUMNS}, u.login AS owner_login
         FROM classes k
         JOIN users u ON u.id = k.owner_id
        WHERE k.id = ? AND k.invite_token = ?`
    )
    .bind(classId, inviteToken)
    .first<ClassRow & { owner_login: string }>();

  return row === null
    ? null
    : { class: toClass(row), ownerLogin: row.owner_login };
}

/**
 * 招待 URL から学生として参加する。参加後の立場を返し、鍵が合わなければ null。
 *
 * 何度踏んでも行は増えない (`ON CONFLICT DO NOTHING`)。既に教員なら教員のまま —
 * 自分のクラスの招待 URL を試しに開いた教員を学生に格下げしない。
 * 閉じたクラスには新しく参加させない (既に所属していれば立場をそのまま返す)。
 */
export async function joinByInviteToken(
  db: D1Database,
  classId: string,
  inviteToken: string,
  userId: number,
  now: number
): Promise<ClassRole | null> {
  const [, result] = await db.batch<{ role: string }>([
    db
      .prepare(
        `INSERT INTO class_members (class_id, user_id, role, joined_at)
           SELECT id, ?, 'student', ? FROM classes
            WHERE id = ? AND invite_token = ? AND archived_at IS NULL
         ON CONFLICT (class_id, user_id) DO NOTHING`
      )
      .bind(userId, now, classId, inviteToken),
    db
      .prepare(
        `SELECT m.role FROM class_members m
           JOIN classes k ON k.id = m.class_id
          WHERE k.id = ? AND k.invite_token = ? AND m.user_id = ?`
      )
      .bind(classId, inviteToken, userId),
  ]);

  const row = result?.results[0];
  return row === undefined ? null : (row.role as ClassRole);
}

/**
 * 招待 URL を作り直す。旧 URL はその場で効かなくなる。教員でなければ null。
 *
 * 既に参加した学生はそのまま残る (URL が漏れたときに締め出すのは参加済みでない人)。
 */
export async function regenerateInviteToken(
  db: D1Database,
  classId: string,
  teacherId: number,
  now: number
): Promise<string | null> {
  const inviteToken = generateInviteToken();
  const result = await db
    .prepare(
      `UPDATE classes SET invite_token = ?, updated_at = ?
        WHERE id = ? AND ${IS_TEACHER}`
    )
    .bind(inviteToken, now, classId, classId, teacherId)
    .run();

  return result.meta.changes > 0 ? inviteToken : null;
}

/** タイトル・説明・学期を書き換える。教員でなければ何も起きず false。 */
export async function updateClass(
  db: D1Database,
  classId: string,
  teacherId: number,
  input: ClassInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE classes SET title = ?, description = ?, term = ?, updated_at = ?
        WHERE id = ? AND ${IS_TEACHER}`
    )
    .bind(
      input.title,
      input.description,
      input.term,
      now,
      classId,
      classId,
      teacherId
    )
    .run();

  return result.meta.changes > 0;
}

/** クラスを閉じる / 開け直す。教員でなければ何も起きず false。 */
export async function setClassArchived(
  db: D1Database,
  classId: string,
  teacherId: number,
  archived: boolean,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE classes SET archived_at = ?, updated_at = ?
        WHERE id = ? AND ${IS_TEACHER}`
    )
    .bind(archived ? now : null, now, classId, classId, teacherId)
    .run();

  return result.meta.changes > 0;
}

/** 自分が所属するクラスを、参加した新しい順に (`/classes`)。 */
export async function listClassesForUser(
  db: D1Database,
  userId: number
): Promise<{ readonly class: Class; readonly role: ClassRole }[]> {
  const { results } = await db
    .prepare(
      `SELECT ${CLASS_COLUMNS}, m.role AS role
         FROM class_members m
         JOIN classes k ON k.id = m.class_id
        WHERE m.user_id = ?
        ORDER BY m.joined_at DESC, k.id DESC`
    )
    .bind(userId)
    .all<ClassRow & { role: string }>();

  return results.map((row) => ({
    class: toClass(row),
    role: row.role as ClassRole,
  }));
}

// --- コレクション -----------------------------------------------------------

/**
 * コレクションを末尾に足す。教員でなければ null。
 *
 * 末尾の位置は同じ文の中で求める。引いてから足す 2 手にすると、2 つの画面から同時に
 * 足したときに位置が重なる。
 */
export async function createCollection(
  db: D1Database,
  classId: string,
  teacherId: number,
  input: CollectionInput,
  now: number
): Promise<ClassCollection | null> {
  const row = await db
    .prepare(
      `INSERT INTO class_collections
         (id, class_id, title, description, position, deadline_at, draft, created_at, updated_at)
       SELECT ?, ?, ?, ?, next, ?, ?, ?, ?
         FROM (SELECT COALESCE(MAX(position) + 1, 0) AS next
                 FROM class_collections WHERE class_id = ?)
        WHERE ${IS_TEACHER}
       RETURNING ${COLLECTION_COLUMNS}`
    )
    .bind(
      generateClassId(),
      classId,
      input.title,
      input.description,
      input.deadlineAt,
      input.draft ? 1 : 0,
      now,
      now,
      classId,
      classId,
      teacherId
    )
    .first<CollectionRow>();

  return row === null ? null : toCollection(row);
}

/** コレクションを書き換える。教員でなければ何も起きず false。 */
export async function updateCollection(
  db: D1Database,
  collectionId: string,
  teacherId: number,
  input: CollectionInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE class_collections
          SET title = ?, description = ?, deadline_at = ?, draft = ?, updated_at = ?
        WHERE id = ?
          AND EXISTS (SELECT 1 FROM class_members tm
                       WHERE tm.class_id = class_collections.class_id
                         AND tm.user_id = ? AND tm.role = 'teacher')`
    )
    .bind(
      input.title,
      input.description,
      input.deadlineAt,
      input.draft ? 1 : 0,
      now,
      collectionId,
      teacherId
    )
    .run();

  return result.meta.changes > 0;
}

/**
 * 並べ替える。`orderedIds` の順に position を 0 から振り直す。教員でなければ false。
 *
 * そのクラスのコレクションでない ID は何も動かさない (`class_id` を条件に含める)。
 * 1 度の `batch()` にまとめ、途中で落ちて位置が半端に重なる状態を残さない。
 */
export async function reorderCollections(
  db: D1Database,
  classId: string,
  teacherId: number,
  orderedIds: readonly string[],
  now: number
): Promise<boolean> {
  const role = await getMembershipRole(db, classId, teacherId);
  if (role !== "teacher") return false;

  await db.batch(
    orderedIds.map((id, index) =>
      db
        .prepare(
          `UPDATE class_collections SET position = ?, updated_at = ?
            WHERE id = ? AND class_id = ? AND ${IS_TEACHER}`
        )
        .bind(index, now, id, classId, classId, teacherId)
    )
  );
  return true;
}

/**
 * コレクションを消す。中の提出も一緒に消える (作品そのものは消えない)。
 * 教員でなければ何も起きず false。
 *
 * 提出を先に消す。外部キーの参照元が残ったまま親を消さないため。
 */
export async function deleteCollection(
  db: D1Database,
  collectionId: string,
  teacherId: number
): Promise<boolean> {
  const ownedCollection = `SELECT c.id FROM class_collections c
      JOIN class_members tm ON tm.class_id = c.class_id
     WHERE c.id = ? AND tm.user_id = ? AND tm.role = 'teacher'`;

  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM class_submissions WHERE collection_id IN (${ownedCollection})`
      )
      .bind(collectionId, teacherId),
    db
      .prepare(`DELETE FROM class_collections WHERE id IN (${ownedCollection})`)
      .bind(collectionId, teacherId),
  ]);

  return (results[1]?.meta.changes ?? 0) > 0;
}

// --- 提出 ------------------------------------------------------------------

/** 提出の判定 (`access.ts` の `canSubmit`) に要る、提出先の状態と自分の立場。 */
export interface SubmitContext {
  readonly classId: string;
  readonly role: ClassRole;
  readonly classArchivedAt: number | null;
  readonly collectionDraft: boolean;
  readonly deadlineAt: number | null;
}

/** 提出先を引く。所属していなければ (コレクションが無いのと同じく) null。 */
export async function getSubmitContext(
  db: D1Database,
  collectionId: string,
  userId: number
): Promise<SubmitContext | null> {
  const row = await db
    .prepare(
      `SELECT c.class_id, m.role, k.archived_at, c.draft, c.deadline_at
         FROM class_collections c
         JOIN classes k ON k.id = c.class_id
         JOIN class_members m ON m.class_id = c.class_id AND m.user_id = ?
        WHERE c.id = ?`
    )
    .bind(userId, collectionId)
    .first<{
      class_id: string;
      role: string;
      archived_at: number | null;
      draft: number;
      deadline_at: number | null;
    }>();

  if (row === null) return null;
  return {
    classId: row.class_id,
    role: row.role as ClassRole,
    classArchivedAt: row.archived_at,
    collectionDraft: row.draft === 1,
    deadlineAt: row.deadline_at,
  };
}

export interface SubmissionInput {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly submittedBy: number;
  /** 出す版 (`sketches.current_revision`)。 */
  readonly revision: string;
  readonly kind: SubmissionKind;
}

/**
 * 作品を出す / 出し直す。書けたら true。
 *
 * 呼び出し側は先に `canSubmit` で許すか・何として置くかを決めておく。ここでは守りの
 * 最後の線として、出す人が所属していること・クラスが閉じていないこと・準備中の
 * コレクションなら教員であることを文の中で確かめる。
 *
 * 出し直しは時刻と版の上書き (締切後の出し直しは Late になる)。**種類が違う置き直しは
 * しない** — 学生の提出を教員が例として置き直すと、提出の記録 (時刻・Late) が
 * 例に化けて消えるため。種類が食い違えば false を返し、呼び出し側が断る。
 */
export async function upsertSubmission(
  db: D1Database,
  input: SubmissionInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO class_submissions
         (collection_id, sketch_id, submitted_by, submitted_at, submitted_revision, kind)
       SELECT c.id, ?, ?, ?, ?, ?
         FROM class_collections c
         JOIN classes k ON k.id = c.class_id
         JOIN class_members m ON m.class_id = c.class_id AND m.user_id = ?
        WHERE c.id = ? AND k.archived_at IS NULL
          AND (c.draft = 0 OR m.role = 'teacher')
       ON CONFLICT (collection_id, sketch_id) DO UPDATE
          SET submitted_by = excluded.submitted_by,
              submitted_at = excluded.submitted_at,
              submitted_revision = excluded.submitted_revision
        WHERE class_submissions.kind = excluded.kind`
    )
    .bind(
      input.sketchId,
      input.submittedBy,
      now,
      input.revision,
      input.kind,
      input.submittedBy,
      input.collectionId
    )
    .run();

  return result.meta.changes > 0;
}

/**
 * 出した作品を外す。外せたら true。
 *
 * 規則は `access.ts` の `canWithdraw` と同じ: 所属していてクラスが閉じていないこと、
 * 学生は自分が出したものだけ、教員は誰のものでも。
 */
export async function deleteSubmission(
  db: D1Database,
  collectionId: string,
  sketchId: string,
  actorId: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `DELETE FROM class_submissions
        WHERE collection_id = ? AND sketch_id = ?
          AND EXISTS (
            SELECT 1 FROM class_collections c
              JOIN classes k ON k.id = c.class_id
              JOIN class_members m ON m.class_id = c.class_id AND m.user_id = ?
             WHERE c.id = class_submissions.collection_id
               AND k.archived_at IS NULL
               AND (m.role = 'teacher' OR class_submissions.submitted_by = ?))`
    )
    .bind(collectionId, sketchId, actorId, actorId)
    .run();

  return result.meta.changes > 0;
}

// --- クラスページ -----------------------------------------------------------

/** 提出 1 件と、並べるための作品。 */
export interface ClassPageSubmission {
  readonly submission: ClassSubmission;
  readonly sketch: SketchWithOwner;
  /** 締切に遅れたか (`isLate`)。example には付けない。 */
  readonly late: boolean;
}

export interface ClassPageCollection {
  readonly collection: ClassCollection;
  /** 例を先に、その後は提出の古い順。 */
  readonly submissions: readonly ClassPageSubmission[];
}

/** クラスページ (`/c/[id]`) に要るものを一括で。 */
export interface ClassPage {
  readonly class: Class;
  readonly role: ClassRole;
  /** 招待 URL の鍵。教員にだけ返し、学生には null。 */
  readonly inviteToken: string | null;
  /** 教員が先、その後は参加の古い順。 */
  readonly members: readonly ClassMember[];
  /** その立場に見えるコレクションだけ (`visibleCollections`)。 */
  readonly collections: readonly ClassPageCollection[];
}

/**
 * クラスページを読む。所属していなければ (未ログインも) null — 呼び出し側は 404 に倒す。
 *
 * 立場を確かめてから中身を読む。中身の 3 つの問い合わせは 1 度の `batch()` で送る。
 * 準備中のコレクションと、その中の提出は教員にしか返さない。削除した作品
 * (墓石 — ADR 0026) は提出の一覧に出さない。
 */
export async function loadClassPage(
  db: D1Database,
  classId: string,
  viewerId: number | null
): Promise<ClassPage | null> {
  if (viewerId === null) return null;

  const head = await db
    .prepare(
      `SELECT ${CLASS_COLUMNS}, k.invite_token, m.role AS role
         FROM classes k
         JOIN class_members m ON m.class_id = k.id AND m.user_id = ?
        WHERE k.id = ?`
    )
    .bind(viewerId, classId)
    .first<ClassRow & { invite_token: string; role: string }>();

  if (head === null) return null;
  const role = head.role as ClassRole;

  const [members, collections, submissions] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT m.user_id, u.login, u.avatar_url, m.role, m.joined_at
           FROM class_members m
           JOIN users u ON u.id = m.user_id
          WHERE m.class_id = ?
          ORDER BY m.role = 'teacher' DESC, m.joined_at, m.user_id`
      )
      .bind(classId),
    db
      .prepare(
        `SELECT ${COLLECTION_COLUMNS} FROM class_collections
          WHERE class_id = ?
          ORDER BY position, created_at, id`
      )
      .bind(classId),
    db
      .prepare(
        `SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                sub.collection_id AS sub_collection_id,
                sub.submitted_by AS sub_submitted_by,
                sub.submitted_at AS sub_submitted_at,
                sub.submitted_revision AS sub_submitted_revision,
                sub.kind AS sub_kind
           FROM class_submissions sub
           JOIN class_collections c ON c.id = sub.collection_id
           JOIN sketches s ON s.id = sub.sketch_id
           JOIN users u ON u.id = s.owner_id
          WHERE c.class_id = ? AND s.deleted_at IS NULL
          ORDER BY sub.kind = 'example' DESC, sub.submitted_at, sub.sketch_id`
      )
      .bind(classId),
  ]);

  const visible = visibleCollections(
    role,
    ((collections?.results ?? []) as CollectionRow[]).map(toCollection)
  );

  const byCollection = new Map<string, ClassPageSubmission[]>(
    visible.map((collection) => [collection.id, []])
  );
  const deadlines = new Map(visible.map((c) => [c.id, c.deadlineAt]));

  for (const row of (submissions?.results ?? []) as SubmissionRow[]) {
    // 見えないコレクションの提出はここで落とす (Map に枠が無い)。
    const list = byCollection.get(row.sub_collection_id);
    if (list === undefined) continue;
    const kind = row.sub_kind as SubmissionKind;
    list.push({
      submission: {
        collectionId: row.sub_collection_id,
        sketchId: row.id,
        submittedBy: row.sub_submitted_by,
        submittedAt: row.sub_submitted_at,
        submittedRevision: row.sub_submitted_revision,
        kind,
      },
      sketch: toSketchWithOwner(row),
      late:
        kind === "submission" &&
        isLate(
          row.sub_submitted_at,
          deadlines.get(row.sub_collection_id) ?? null
        ),
    });
  }

  return {
    class: toClass(head),
    role,
    inviteToken: role === "teacher" ? head.invite_token : null,
    members: ((members?.results ?? []) as MemberRow[]).map(toMember),
    collections: visible.map((collection) => ({
      collection,
      submissions: byCollection.get(collection.id) ?? [],
    })),
  };
}
