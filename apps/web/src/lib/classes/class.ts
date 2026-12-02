/**
 * クラス (#207) のデータの形。
 *
 * D1 にも DOM にも触らない。表の定義は `migrations/0018_classes.sql`。
 */

/** クラスの中での立場。作成者は teacher として所属する。 */
export const CLASS_ROLES = ["teacher", "student"] as const;

export type ClassRole = (typeof CLASS_ROLES)[number];

/** 提出の種類。example = 教員が置いた例、submission = 学生の提出。 */
export const SUBMISSION_KINDS = ["example", "submission"] as const;

export type SubmissionKind = (typeof SUBMISSION_KINDS)[number];

/**
 * クラス 1 件。
 *
 * 招待 URL の鍵は持たせない。知っていれば誰でも参加できる値なので、学生にも渡る
 * この形に混ぜず、教員にだけ別の口 (`ClassPage.inviteToken` など) で返す。
 */
export interface Class {
  readonly id: string;
  readonly ownerId: number;
  readonly title: string;
  readonly description: string;
  /** 学期 (自由記述)。 */
  readonly term: string;
  /** 閉じた時刻。閉じたクラスは読めるが提出を受けない。 */
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ClassInput {
  readonly title: string;
  readonly description: string;
  readonly term: string;
}

export interface ClassMember {
  readonly userId: number;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly role: ClassRole;
  readonly joinedAt: number;
}

export interface ClassCollection {
  readonly id: string;
  readonly classId: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  /** 締切。null は締切なし。 */
  readonly deadlineAt: number | null;
  /** 準備中。教員にしか見えない。 */
  readonly draft: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CollectionInput {
  readonly title: string;
  readonly description: string;
  readonly deadlineAt: number | null;
  readonly draft: boolean;
}

export interface ClassSubmission {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly submittedBy: number;
  readonly submittedAt: number;
  /** 出した時点の版 (Gist の SHA)。 */
  readonly submittedRevision: string;
  readonly kind: SubmissionKind;
}
