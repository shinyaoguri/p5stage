/**
 * スタジオ (#207 / #282) のデータの形。
 *
 * D1 にも DOM にも触らない。表の定義は `migrations/0028_studios.sql`。
 */

/** スタジオの中での立場。作成者は host として所属する。 */
export const STUDIO_ROLES = ["host", "member"] as const;

export type StudioRole = (typeof STUDIO_ROLES)[number];

/** 作品の置き方。pick = 主催が置いた作品、entry = メンバーが出した作品。 */
export const ENTRY_KINDS = ["pick", "entry"] as const;

export type EntryKind = (typeof ENTRY_KINDS)[number];

/**
 * スタジオ 1 件。
 *
 * 招待 URL の鍵は持たせない。知っていれば誰でも参加できる値なので、メンバーにも渡る
 * この形に混ぜず、主催にだけ別の口 (`StudioPage.inviteToken` など) で返す。
 */
export interface Studio {
  readonly id: string;
  readonly ownerId: number;
  readonly title: string;
  readonly description: string;
  /** 受付を閉じた時刻。閉じたスタジオは読めるが作品を受けない。 */
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StudioInput {
  readonly title: string;
  readonly description: string;
}

export interface StudioMember {
  readonly userId: number;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly role: StudioRole;
  readonly joinedAt: number;
}

export interface StudioCollection {
  readonly id: string;
  readonly studioId: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  /** 締切。null は締切なし。 */
  readonly deadlineAt: number | null;
  /** 準備中。主催にしか見えない。 */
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

export interface StudioEntry {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly addedBy: number;
  readonly addedAt: number;
  /** 出した時点の版 (Gist の SHA)。 */
  readonly addedRevision: string;
  readonly kind: EntryKind;
}
