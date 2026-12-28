/**
 * スタジオ (#207 / #282 / #283) の読み書き (D1)。表は `migrations/0028_studios.sql` と
 * `0029_studio_visibility.sql`。
 *
 * 書き方は `lib/sketches/store.ts` に倣う。**更新系は権限を SQL の条件に含める** —
 * 「引いてから呼び出し側で立場を比べる」形にすると、比べ忘れた経路が 1 つでもあれば
 * 他人のスタジオを書き換えられてしまう。主催だけの操作は `studio_members` に host の
 * 行があることを、作品を出すことは所属していて受付を閉じていないことを、文の中で確かめる。
 * 何を誰に許すかの規則そのものは `access.ts` が正本で、ここの条件はその守りの最後の線。
 *
 * 「見つからない」と「権限が無い」は区別せず false / null を返す。区別すると、
 * 非所属者がスタジオの存在を ID から確かめられてしまう。
 */

import type { CastFitMode } from "@p5stage/shared";
import {
  assertCreatable,
  CREATION_COUNTS,
  CREATION_LIMITS,
  CreationLimitError,
} from "../limits/creation";
import { GIST_IN_SCOPE, type GistScope } from "../sketches/gist-ref";
import {
  getSketch,
  LIVE_SKETCH_CONDITION,
  STUDIO_LIVE_SKETCH_CONDITION,
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "../sketches/store";
import {
  isModerationHold,
  type StudioReportSubject,
} from "../moderation/report";
import { notHiddenSql } from "../sketches/hidden-sessions";
import { notReplacedSql, replacementSql } from "../sketches/revision-aliases";
import type { RevisionEntry } from "../sketches/revision-log";
import type { SketchWithOwner } from "../sketches/sketch";
import {
  canViewStudio,
  isAfterDeadline,
  studioDescriptionsShown,
  isEntryShown,
  awardsShown,
  visibleCollections,
  type HostChange,
  memberNamesVisible,
} from "./access";
import { orderByAward } from "./award";
import { duplicateCollections, duplicateOffset } from "./duplicate";
import { countFeedbackByEntry, feedbackCountKey } from "./feedback-store";
import { generateInviteToken, generateStudioId } from "./id";
import { containsPattern, type ListedStudio } from "./listing";
import { LINEAGE_LIMIT, LINEAGE_MAX_DEPTH, type LineageItem } from "./lineage";
import type { GistCloneTarget } from "./gist-clone";
import { readShow } from "./show";
import type { SubmitTargetRow } from "./submit-target";
import { templateRejection, type TemplateRejection } from "./template";
import type {
  CollectionInput,
  EntryAward,
  EntryKind,
  Studio,
  StudioCollection,
  StudioEntry,
  StudioAccessInput,
  StudioInput,
  StudioMember,
  StudioRole,
  StudioVisibility,
  JoinPolicy,
  RemovedMember,
} from "./studio";
import {
  SUBMISSION_LIMIT,
  type Submission,
  type SubmissionCollection,
  type SubmissionPerson,
} from "./submissions";
import type { EntryArrangement, ShowChange } from "./input";

interface StudioRow {
  readonly id: string;
  readonly owner_id: number;
  readonly title: string;
  readonly description: string;
  readonly archived_at: number | null;
  readonly visibility: string;
  readonly join_policy: string;
  readonly name_hint: string | null;
  readonly gist_clone: number;
  readonly moderation_hold: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface CollectionRow {
  readonly id: string;
  readonly studio_id: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  readonly deadline_at: number | null;
  readonly draft: number;
  readonly hosts_only: number;
  readonly template_sketch_id: string | null;
  readonly opens_at: number | null;
  readonly close_at_deadline: number;
  readonly entry_limit: number | null;
  readonly public_only: number;
  readonly share_work: number;
  readonly stage_id: string | null;
  readonly play_seconds: number | null;
  readonly program_chosen: number;
  readonly show: string | null;
  readonly results_published_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface MemberRow {
  readonly user_id: number;
  readonly login: string;
  readonly avatar_url: string | null;
  readonly role: string;
  readonly joined_at: number;
  readonly display_name: string | null;
}

interface EntryRow extends SketchWithOwnerRow {
  readonly entry_collection_id: string;
  readonly entry_added_by: number;
  readonly entry_added_at: number;
  readonly entry_added_revision: string;
  readonly entry_kind: string;
  readonly entry_exposed: number;
  readonly entry_hide_code: number;
  readonly entry_award: string | null;
  readonly entry_award_rank: number | null;
  readonly entry_position: number | null;
  readonly entry_play_seconds: number | null;
  readonly entry_mapping_id: string | null;
  readonly entry_fit: string | null;
  readonly entry_in_program: number;
  readonly entry_shown: number;
}

/** 招待の鍵は含めない (`Studio` の約束 — studio.ts)。 */
const STUDIO_COLUMNS =
  "st.id, st.owner_id, st.title, st.description, st.archived_at, st.visibility, st.join_policy, st.name_hint, st.gist_clone, st.moderation_hold, st.created_at, st.updated_at";

const COLLECTION_COLUMNS =
  "id, studio_id, title, description, position, deadline_at, draft, hosts_only, template_sketch_id, opens_at, close_at_deadline, entry_limit, public_only, share_work, stage_id, play_seconds, program_chosen, show, results_published_at, created_at, updated_at";

/**
 * 「? の利用者が ? のスタジオの主催である」。bind は (studioId, userId) の順。
 * 主催だけの更新系はどれもこれを WHERE に入れる。
 *
 * 削除したスタジオ (#364) の主催は主催でない — ここで落とすので、主催だけの書き込みは
 * 削除したスタジオに何も書けない。
 */
const IS_HOST = `EXISTS (
  SELECT 1 FROM studio_members hm
    JOIN studios hs ON hs.id = hm.studio_id AND hs.deleted_at IS NULL
   WHERE hm.studio_id = ? AND hm.user_id = ? AND hm.role = 'host')`;

/**
 * コレクション `c` の受付が始まっている (#530)。bind は今の時刻 1 つ。開始ちょうどは受付中
 * (`access.ts` の `receivingState` と同じ境界)。
 */
const RECEIVING_STARTED = "(c.opens_at IS NULL OR c.opens_at <= ?)";

/**
 * コレクション `c` が締切で受付を止めていない (#530)。bind は今の時刻 1 つ。締切ちょうどは
 * 間に合った扱い (`isAfterDeadline` と同じ境界)。
 */
const RECEIVING_NOT_CLOSED =
  "(c.close_at_deadline = 0 OR c.deadline_at IS NULL OR ? <= c.deadline_at)";

/**
 * 「? の利用者を ? のスタジオから外した記録が無い」。bind は (userId, studioId) の順で、
 * 外側の行の `studios` の id を相関に使う。参加の INSERT に置き、外した人を断る (#364)。
 */
const NOT_REMOVED = `NOT EXISTS (
  SELECT 1 FROM studio_removed_members rm
   WHERE rm.user_id = ? AND rm.studio_id = studios.id)`;

/**
 * 運営が新しい参加を止めていない (#529 — `access.ts` の `joinStopped` と同じ規則)。参加の
 * INSERT に置く。`pending` は止めない。
 */
const JOIN_NOT_STOPPED = "moderation_hold IS NOT 'hidden'";

function toStudio(row: StudioRow): Studio {
  return {
    id: row.id,
    ownerId: row.owner_id,
    title: row.title,
    description: row.description,
    archivedAt: row.archived_at,
    // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
    visibility: row.visibility as StudioVisibility,
    joinPolicy: row.join_policy as JoinPolicy,
    // CHECK が 5 つに縛っているが、型を合わせるついでに識別子でないものは null に倒す。
    nameHint: row.name_hint,
    gistClone: row.gist_clone === 1,
    moderationHold: isModerationHold(row.moderation_hold)
      ? row.moderation_hold
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toCollection(row: CollectionRow): StudioCollection {
  return {
    id: row.id,
    studioId: row.studio_id,
    title: row.title,
    description: row.description,
    position: row.position,
    deadlineAt: row.deadline_at,
    draft: row.draft === 1,
    hostsOnly: row.hosts_only === 1,
    templateSketchId: row.template_sketch_id,
    opensAt: row.opens_at,
    closeAtDeadline: row.close_at_deadline === 1,
    entryLimit: row.entry_limit,
    publicOnly: row.public_only === 1,
    shareWork: row.share_work === 1,
    stageId: row.stage_id,
    playSeconds: row.play_seconds,
    show: readShow(row.show),
    resultsPublishedAt: row.results_published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMember(row: MemberRow): StudioMember {
  return {
    userId: row.user_id,
    login: row.login,
    avatarUrl: row.avatar_url,
    // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
    role: row.role as StudioRole,
    joinedAt: row.joined_at,
    displayName: row.display_name,
  };
}

// --- スタジオと所属 ---------------------------------------------------------

/**
 * スタジオを作る。作った人は host として所属する。
 *
 * 2 文を 1 度の `batch()` (トランザクション) にまとめる。途中で落ちて
 * **主催のいないスタジオ**が残ると、誰も管理できない器になる。
 */
export async function createStudio(
  db: D1Database,
  ownerId: number,
  input: StudioInput,
  now: number
): Promise<{ readonly studio: Studio; readonly inviteToken: string }> {
  const id = generateStudioId();
  const inviteToken = generateInviteToken();

  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO studios
           (id, owner_id, title, description, invite_token, archived_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, NULL, ?, ?
          WHERE ${CREATION_COUNTS.studio} < ?`
      )
      .bind(
        id,
        ownerId,
        input.title,
        input.description,
        inviteToken,
        now,
        now,
        ownerId,
        CREATION_LIMITS.studio
      ),
    // 上限で作れなかったときは、所属も 0 行になる。
    db
      .prepare(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
         SELECT id, owner_id, 'host', ? FROM studios WHERE id = ?`
      )
      .bind(now, id),
  ]);
  if (!created?.meta.changes) throw new CreationLimitError("studio");

  return {
    studio: {
      id,
      ownerId,
      title: input.title,
      description: input.description,
      archivedAt: null,
      // 作るときは既定 (所属者だけ・招待 URL だけ)。範囲はスタジオページで広げる。
      visibility: "members",
      joinPolicy: "invite",
      nameHint: null,
      // Gist のまとめての取得は既定でオフ (#446)。主催が設定ページで許す。
      gistClone: false,
      moderationHold: null,
      createdAt: now,
      updatedAt: now,
    },
    inviteToken,
  };
}

/**
 * 次の回のために複製する (#272)。主催でなければ何も作らず null。
 *
 * 写すのは設定 (見える範囲・参加の仕方・既定のライセンス) とコレクションの形
 * (`duplicateCollections` — 締切は週単位でずらす)、主催のピック (#1430 / ADR 1430) だけ。
 * メンバーの作品・メンバー・招待の鍵は持ち越さず、受付は開いた状態で始める。複製した人が
 * 作成者・主催になる。
 *
 * ピックは、複製した人が今の版で置き直したものとして写す。並び順は、並べ替えた番号に加えて
 * 置いた順も保つ (番号の無い行は置いた時刻の順に並ぶので、1 ミリ秒ずつずらす)。外に出して
 * いなかった限定公開の作品 (`exposed`) は、複製でも出さない。
 *
 * 新しいスタジオの行は `INSERT … SELECT … WHERE 主催` で入れる。読んでから書くまでに
 * 主催でなくなっていれば 0 行になり、続く所属とコレクションの INSERT が外部キーで
 * 落ちて、`batch()` ごと巻き戻る (半端なスタジオを残さない)。
 */
export async function duplicateStudio(
  db: D1Database,
  sourceId: string,
  hostId: number,
  input: StudioInput,
  now: number
): Promise<{ readonly studio: Studio; readonly inviteToken: string } | null> {
  const source = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS} FROM studios st WHERE st.id = ? AND ${IS_HOST}`
    )
    .bind(sourceId, sourceId, hostId)
    .first<StudioRow>();
  if (source === null) return null;
  await assertCreatable(db, "studio", hostId);

  const collections = await db
    .prepare(
      `SELECT ${COLLECTION_COLUMNS} FROM studio_collections WHERE studio_id = ?`
    )
    .bind(sourceId)
    .all<CollectionRow>();
  const copies = duplicateCollections(
    (collections.results ?? []).map(toCollection),
    duplicateOffset(source.created_at, now)
  ).map((copy) => ({ ...copy, id: generateStudioId() }));

  const id = generateStudioId();
  const inviteToken = generateInviteToken();
  await db.batch([
    db
      .prepare(
        `INSERT INTO studios
           (id, owner_id, title, description, invite_token, archived_at,
            visibility, join_policy, name_hint, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, NULL, visibility, join_policy, name_hint, ?, ?
           FROM studios WHERE id = ? AND ${IS_HOST}`
      )
      .bind(
        id,
        hostId,
        input.title,
        input.description,
        inviteToken,
        now,
        now,
        sourceId,
        sourceId,
        hostId
      ),
    db
      .prepare(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
         VALUES (?, ?, 'host', ?)`
      )
      .bind(id, hostId, now),
    ...copies.map((copy) =>
      db
        .prepare(
          `INSERT INTO studio_collections
             (id, studio_id, title, description, position, deadline_at, draft, hosts_only,
              template_sketch_id, opens_at, close_at_deadline, entry_limit, public_only,
              share_work, stage_id, play_seconds, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          copy.id,
          id,
          copy.title,
          copy.description,
          copy.position,
          copy.deadlineAt,
          copy.draft ? 1 : 0,
          copy.hostsOnly ? 1 : 0,
          copy.templateSketchId,
          copy.opensAt,
          copy.closeAtDeadline ? 1 : 0,
          copy.entryLimit,
          copy.publicOnly ? 1 : 0,
          copy.shareWork ? 1 : 0,
          copy.stageId,
          copy.playSeconds,
          now,
          now
        )
    ),
    ...copies.map((copy) =>
      db
        .prepare(
          `INSERT INTO studio_entries
             (collection_id, sketch_id, added_by, added_at, added_revision, kind,
              exposed, hide_code, position, play_seconds, mapping_id, fit)
           SELECT ?, e.sketch_id, ?,
                  ? + ROW_NUMBER() OVER (ORDER BY e.added_at, e.sketch_id),
                  s.current_revision, 'pick', e.exposed, e.hide_code, e.position,
                  e.play_seconds, e.mapping_id, e.fit
             FROM studio_entries e
             JOIN sketches s ON s.id = e.sketch_id
            WHERE e.collection_id = ? AND e.kind = 'pick'
              AND s.deleted_at IS NULL AND s.current_revision IS NOT NULL`
        )
        .bind(copy.id, hostId, now, copy.sourceId)
    ),
  ]);

  const copied = toStudio(source);
  return {
    studio: {
      ...copied,
      // Gist のまとめての取得は引き継がない (#446 / ADR 0087 の決定 4)。表の既定 (0) と合わせる。
      gistClone: false,
      // 運営の処分は引き継がない。複製は新しいスタジオで、処分は通報を受けたスタジオに付く
      // (複製したスタジオも通報できる)。表の既定 (NULL) と合わせる。
      moderationHold: null,
      id,
      ownerId: hostId,
      title: input.title,
      description: input.description,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    },
    inviteToken,
  };
}

/** そのスタジオでの立場。所属していなければ (未ログインも) null。 */
export async function getMembershipRole(
  db: D1Database,
  studioId: string,
  userId: number | null
): Promise<StudioRole | null> {
  if (userId === null) return null;
  const row = await db
    .prepare(
      `SELECT m.role FROM studio_members m
         JOIN studios st ON st.id = m.studio_id
        WHERE m.studio_id = ? AND m.user_id = ? AND st.deleted_at IS NULL`
    )
    .bind(studioId, userId)
    .first<{ role: string }>();

  return row === null ? null : (row.role as StudioRole);
}

/**
 * スタジオを通報できるかの判断に要る状態 (#529 — `planStudioReport`)。削除した・無い
 * スタジオは null。見られるか (`canViewStudio`) と、通報する人が主催か。
 */
export async function getStudioReportSubject(
  db: D1Database,
  studioId: string,
  userId: number
): Promise<StudioReportSubject | null> {
  const row = await db
    .prepare(
      `SELECT st.visibility, m.role
         FROM studios st
         LEFT JOIN studio_members m ON m.studio_id = st.id AND m.user_id = ?
        WHERE st.id = ? AND st.deleted_at IS NULL`
    )
    .bind(userId, studioId)
    .first<{ visibility: string; role: string | null }>();
  if (row === null) return null;
  const role = row.role as StudioRole | null;
  return {
    viewable: canViewStudio(role, row.visibility as StudioVisibility),
    host: role === "host",
  };
}

/** 招待ページ (`/studios/[id]/join/[token]`) に出す、参加先のスタジオ。 */
export interface InviteTarget {
  readonly studio: Studio;
  /** 作った人の login。「誰の集まりか」を参加の前に確かめられるように出す。 */
  readonly ownerLogin: string;
}

/**
 * 招待の鍵が合うスタジオを引く。合わなければ (再発行で古くなった鍵も) null。
 *
 * 参加はさせない (`joinByInviteToken` の役目)。鍵を知っている人は参加できるので、
 * 見せるのはその人がどのみち見られるものの一部 — タイトル・作った人だけ。
 */
export async function getInviteTarget(
  db: D1Database,
  studioId: string,
  inviteToken: string
): Promise<InviteTarget | null> {
  const row = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS}, u.login AS owner_login
         FROM studios st
         JOIN users u ON u.id = st.owner_id
        WHERE st.id = ? AND st.invite_token = ? AND st.deleted_at IS NULL`
    )
    .bind(studioId, inviteToken)
    .first<StudioRow & { owner_login: string }>();

  return row === null
    ? null
    : { studio: toStudio(row), ownerLogin: row.owner_login };
}

/**
 * 作業中を見せ合うコレクション (#859 / ADR 0131) が、準備中でないものに 1 つでもあるか。
 * 参加の画面で、参加する前に告知するのに使う (Gist の一括取得の告知と同じ作法)。
 */
export async function studioSharesWork(
  db: D1Database,
  studioId: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM studio_collections
                       WHERE studio_id = ? AND draft = 0 AND share_work = 1) AS shares`
    )
    .bind(studioId)
    .first<{ shares: number }>();
  return row?.shares === 1;
}

/**
 * 招待 URL からメンバーとして参加する。参加後の立場を返し、鍵が合わなければ null。
 *
 * 何度踏んでも行は増えない (`ON CONFLICT DO NOTHING`)。既に主催なら主催のまま —
 * 自分のスタジオの招待 URL を試しに開いた主催をメンバーに格下げしない。
 * 受付を閉じたスタジオと、運営が制限したスタジオ (#529) には新しく参加させない
 * (既に所属していれば立場をそのまま返す)。
 */
export async function joinByInviteToken(
  db: D1Database,
  studioId: string,
  inviteToken: string,
  userId: number,
  now: number
): Promise<StudioRole | null> {
  const [, result] = await db.batch<{ role: string }>([
    db
      .prepare(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
           SELECT id, ?, 'member', ? FROM studios
            WHERE id = ? AND invite_token = ? AND archived_at IS NULL
              AND deleted_at IS NULL AND ${JOIN_NOT_STOPPED} AND ${NOT_REMOVED}
         ON CONFLICT (studio_id, user_id) DO NOTHING`
      )
      .bind(userId, now, studioId, inviteToken, userId),
    db
      .prepare(
        `SELECT m.role FROM studio_members m
           JOIN studios st ON st.id = m.studio_id
          WHERE st.id = ? AND st.invite_token = ? AND m.user_id = ?
            AND st.deleted_at IS NULL`
      )
      .bind(studioId, inviteToken, userId),
  ]);

  const row = result?.results[0];
  return row === undefined ? null : (row.role as StudioRole);
}

/**
 * ページの「参加する」からメンバーとして参加する (ADR 0043 の決定 7)。参加後の立場を返し、
 * 参加させられなければ null。
 *
 * 許す条件 (`access.ts` の `canJoinOpen` — members 以外かつ open で受付中、運営が参加を
 * 止めていない) を INSERT の
 * 条件に置く。主催が参加の仕方を invite に戻した直後に古い画面から押されても入れない。
 * 既に所属していれば (主催も) 立場をそのまま返す — 招待 URL の参加と同じ。
 */
export async function joinOpenStudio(
  db: D1Database,
  studioId: string,
  userId: number,
  now: number
): Promise<StudioRole | null> {
  const [, result] = await db.batch<{ role: string }>([
    db
      .prepare(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
           SELECT id, ?, 'member', ? FROM studios
            WHERE id = ? AND visibility <> 'members' AND join_policy = 'open'
              AND archived_at IS NULL AND deleted_at IS NULL
              AND ${JOIN_NOT_STOPPED} AND ${NOT_REMOVED}
         ON CONFLICT (studio_id, user_id) DO NOTHING`
      )
      .bind(userId, now, studioId, userId),
    db
      .prepare(
        `SELECT m.role FROM studio_members m
           JOIN studios st ON st.id = m.studio_id
          WHERE m.studio_id = ? AND m.user_id = ? AND st.deleted_at IS NULL`
      )
      .bind(studioId, userId),
  ]);

  const row = result?.results[0];
  return row === undefined ? null : (row.role as StudioRole);
}

/**
 * スタジオの中だけで使う名前を名乗る・変える・消す (#538 / ADR 0082 の決定 1)。
 * 名乗れるのは本人だけなので、所属の行は自分のものだけを書く。所属していなければ
 * (外された・削除したスタジオも) 何も起きず false。`name` が null なら未設定に戻す。
 */
export async function setMemberName(
  db: D1Database,
  studioId: string,
  userId: number,
  name: string | null
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_members SET display_name = ?
        WHERE studio_id = ? AND user_id = ?
          AND EXISTS (SELECT 1 FROM studios st
                       WHERE st.id = studio_members.studio_id
                         AND st.deleted_at IS NULL)`
    )
    .bind(name, studioId, userId)
    .run();
  return result.meta.changes > 0;
}

/** 名前の入力例を変える (主催だけ)。null は示さない。主催でなければ false。 */
export async function updateStudioNameHint(
  db: D1Database,
  studioId: string,
  hostId: number,
  nameHint: string | null,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studios SET name_hint = ?, updated_at = ?
        WHERE id = ? AND deleted_at IS NULL AND ${IS_HOST}`
    )
    .bind(nameHint, now, studioId, studioId, hostId)
    .run();
  return result.meta.changes > 0;
}

/**
 * 招待 URL を作り直す。旧 URL はその場で効かなくなる。主催でなければ null。
 *
 * 既に参加したメンバーはそのまま残る (URL が漏れたときに締め出すのは参加済みでない人)。
 */
export async function regenerateInviteToken(
  db: D1Database,
  studioId: string,
  hostId: number,
  now: number
): Promise<string | null> {
  const inviteToken = generateInviteToken();
  const result = await db
    .prepare(
      `UPDATE studios SET invite_token = ?, updated_at = ?
        WHERE id = ? AND ${IS_HOST}`
    )
    .bind(inviteToken, now, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0 ? inviteToken : null;
}

/** タイトル・説明を書き換える。主催でなければ何も起きず false。 */
export async function updateStudio(
  db: D1Database,
  studioId: string,
  hostId: number,
  input: StudioInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studios SET title = ?, description = ?, updated_at = ?
        WHERE id = ? AND ${IS_HOST}`
    )
    .bind(input.title, input.description, now, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 見える範囲と参加の仕方を変える (ADR 0043 の決定 6・7)。主催でなければ何も起きず false。
 *
 * 2 つを 1 文で書く。open は unlisted のときだけという組の約束は、入力の検証
 * (`parseStudioAccessInput`) と表の CHECK の両方で守る。範囲を広げても、出された
 * 作品の `exposed` は書き換えない — members の間に出された限定公開の作品は外に出ない。
 */
export async function updateStudioAccess(
  db: D1Database,
  studioId: string,
  hostId: number,
  input: StudioAccessInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studios SET visibility = ?, join_policy = ?, updated_at = ?
        WHERE id = ? AND ${IS_HOST}`
    )
    .bind(input.visibility, input.joinPolicy, now, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 主催がメンバーの作品の Gist をまとめて取得できるか (#446 / ADR 0087) を切り替える。
 * 主催 (共同主催を含む) でなければ何も起きず false。
 *
 * 出された作品の記録 (`studio_entries.gist_clone`) には触らない。オフにしている間は
 * スクリプトを誰にも渡さず (`listGistCloneTargets`)、オンに戻せば、オンの間に出された
 * 作品がまた対象になる。オフの間に出された作品は、オンに戻しても対象にならない。
 */
export async function updateStudioGistClone(
  db: D1Database,
  studioId: string,
  hostId: number,
  enabled: boolean,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studios SET gist_clone = ?, updated_at = ?
        WHERE id = ? AND ${IS_HOST}`
    )
    .bind(enabled ? 1 : 0, now, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 主催の立場を変える (#271)。`promote` はメンバーを主催に、`demote` は共同主催を
 * メンバーに戻す。変えられなければ何も起きず false — 呼び出し側は 404 に倒す。
 *
 * 規則の正本は純関数 `canChangeHost`。同じ規則を WHERE にも持たせ、守りの最後の線にする。
 *
 * - 主催にするのは作成者 (`owner_id`) だけ。対象はこのスタジオのメンバー
 * - 外すのは作成者か本人 (降りる)。対象は作成者でない主催
 *
 * 所属の行は消さず、参加した時刻も変えない (出した作品と所属はそのまま)。
 */
export async function changeHostRole(
  db: D1Database,
  studioId: string,
  actorId: number,
  targetUserId: number,
  change: HostChange
): Promise<boolean> {
  const isOwner = `EXISTS (
    SELECT 1 FROM studios o
     WHERE o.id = ? AND o.owner_id = ? AND o.deleted_at IS NULL)`;
  const statement =
    change === "promote"
      ? db
          .prepare(
            `UPDATE studio_members SET role = 'host'
              WHERE studio_id = ? AND user_id = ? AND role = 'member'
                AND ${isOwner}`
          )
          .bind(studioId, targetUserId, studioId, actorId)
      : db
          .prepare(
            `UPDATE studio_members SET role = 'member'
              WHERE studio_id = ? AND user_id = ? AND role = 'host'
                AND EXISTS (
                  SELECT 1 FROM studios d WHERE d.id = studio_members.studio_id
                     AND d.deleted_at IS NULL)
                AND NOT EXISTS (
                  SELECT 1 FROM studios t WHERE t.id = ? AND t.owner_id = ?)
                AND (? = ? OR ${isOwner})`
          )
          .bind(
            studioId,
            targetUserId,
            studioId,
            targetUserId,
            actorId,
            targetUserId,
            studioId,
            actorId
          );

  const result = await statement.run();
  return result.meta.changes > 0;
}

/** 受付を閉じる / 開け直す。主催でなければ何も起きず false。 */
export async function setStudioArchived(
  db: D1Database,
  studioId: string,
  hostId: number,
  archived: boolean,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studios SET archived_at = ?, updated_at = ?
        WHERE id = ? AND ${IS_HOST}`
    )
    .bind(archived ? now : null, now, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/** 自分が所属するスタジオを、参加した新しい順に (`/studios`)。 */
export async function listStudiosForUser(
  db: D1Database,
  userId: number
): Promise<{ readonly studio: Studio; readonly role: StudioRole }[]> {
  const { results } = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS}, m.role AS role
         FROM studio_members m
         JOIN studios st ON st.id = m.studio_id
        WHERE m.user_id = ? AND st.deleted_at IS NULL
        ORDER BY m.joined_at DESC, st.id DESC`
    )
    .bind(userId)
    .all<StudioRow & { role: string }>();

  return results.map((row) => ({
    studio: toStudio(row),
    role: row.role as StudioRole,
  }));
}

/** エディタから出すときの候補の上限 (#277)。 */
export const SUBMIT_TARGET_LIMIT = 200;

/**
 * エディタから作品を出すときの出し先の候補 (#277 / ADR 0059)。
 *
 * 自分が所属していて受付を閉じていないスタジオの、コレクション。準備中のコレクションは
 * 主催にだけ返す (`upsertEntry` の条件と同じ — 返した候補が出すときに断られないように)。
 * `sketchId` を渡すと、その作品がそのコレクションに置かれている行を添える (出しているか・
 * 出し直せるかを示すため)。作品が自分のものかは呼び出し側が確かめる。
 *
 * 並びはスタジオに参加した新しい順・コレクションの並び順。`SUBMIT_TARGET_LIMIT` 件まで。
 */
export async function listSubmitTargets(
  db: D1Database,
  userId: number,
  sketchId: string | null
): Promise<SubmitTargetRow[]> {
  const { results } = await db
    .prepare(
      `SELECT st.id AS studio_id, st.title AS studio_title,
              st.visibility AS studio_visibility,
              st.gist_clone AS studio_gist_clone,
              m.role, m.joined_at,
              c.id AS collection_id, c.title AS collection_title, c.position,
              c.deadline_at, c.draft, c.hosts_only, c.opens_at, c.close_at_deadline,
              c.entry_limit, c.public_only, c.share_work,
              (SELECT s.name FROM stages s WHERE s.id = c.stage_id) AS stageName,
              (SELECT COUNT(*) FROM studio_entries x
                WHERE x.collection_id = c.id AND x.kind = 'entry' AND x.added_by = m.user_id)
                AS own_entries,
              e.kind AS entry_kind, e.added_revision, e.added_at
         FROM studio_members m
         JOIN studios st ON st.id = m.studio_id
         JOIN studio_collections c ON c.studio_id = st.id
         LEFT JOIN studio_entries e ON e.collection_id = c.id AND e.sketch_id = ?
        WHERE m.user_id = ? AND st.archived_at IS NULL AND st.deleted_at IS NULL
          AND (c.draft = 0 OR m.role = 'host')
        ORDER BY m.joined_at DESC, st.id DESC, c.position, c.id
        LIMIT ?`
    )
    .bind(sketchId, userId, SUBMIT_TARGET_LIMIT)
    .all<{
      studio_id: string;
      studio_title: string;
      studio_visibility: string;
      studio_gist_clone: number;
      role: string;
      joined_at: number;
      collection_id: string;
      collection_title: string;
      position: number;
      deadline_at: number | null;
      draft: number;
      hosts_only: number;
      opens_at: number | null;
      close_at_deadline: number;
      entry_limit: number | null;
      own_entries: number;
      public_only: number;
      share_work: number;
      stageName: string | null;
      entry_kind: string | null;
      added_revision: string | null;
      added_at: number | null;
    }>();

  return results.map((row) => ({
    studioId: row.studio_id,
    studioTitle: row.studio_title,
    studioVisibility: row.studio_visibility as StudioVisibility,
    studioGistClone: row.studio_gist_clone === 1,
    role: row.role as StudioRole,
    joinedAt: row.joined_at,
    collectionId: row.collection_id,
    collectionTitle: row.collection_title,
    position: row.position,
    deadlineAt: row.deadline_at,
    opensAt: row.opens_at,
    closeAtDeadline: row.close_at_deadline === 1,
    entryLimit: row.entry_limit,
    ownEntries: row.own_entries,
    publicOnly: row.public_only === 1,
    shareWork: row.share_work === 1,
    stageName: row.stageName,
    draft: row.draft === 1,
    hostsOnly: row.hosts_only === 1,
    existing:
      row.entry_kind === null ||
      row.added_revision === null ||
      row.added_at === null
        ? null
        : {
            kind: row.entry_kind as EntryKind,
            addedRevision: row.added_revision,
            addedAt: row.added_at,
          },
  }));
}

// --- 削除と、メンバーを外す (#364 / ADR 0072) ----------------------------------

/**
 * スタジオを削除する (論理削除)。作成者でなければ何も起きず false。
 *
 * 行は消さず `deleted_at` を入れる。以後、このモジュールの読み書きはどれも削除した
 * スタジオを「無い」と同じに扱う (`IS_HOST` と各文の `deleted_at IS NULL`)。コレクションと
 * 出された作品の記録は残し、スタジオと一緒に読めなくなる。規則は `access.ts` の
 * `canDeleteStudio` と同じ。
 */
export async function deleteStudio(
  db: D1Database,
  studioId: string,
  actorId: number,
  now: number
): Promise<boolean> {
  const [result] = await db.batch([
    db
      .prepare(
        `UPDATE studios SET deleted_at = ?, updated_at = ?
          WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND ${IS_HOST}`
      )
      .bind(now, now, studioId, actorId, studioId, actorId),
    // 名乗った名前は消す (ADR 0082 の決定 4)。削除したスタジオは誰も読まないので、
    // 個人情報だけを持ち続ける理由が無い。上の文で消せたときだけ効く (作成者の操作)。
    db
      .prepare(
        `UPDATE studio_members SET display_name = NULL
          WHERE studio_id = ? AND display_name IS NOT NULL
            AND EXISTS (SELECT 1 FROM studios d
                         WHERE d.id = ? AND d.owner_id = ? AND d.deleted_at = ?)`
      )
      .bind(studioId, studioId, actorId, now),
  ]);

  return (result?.meta.changes ?? 0) > 0;
}

/**
 * メンバーを名簿から外す。外せたら true、外せなければ (理由を問わず) false。
 *
 * 規則は `access.ts` の `canRemoveMember` と同じ: 外すのは主催、対象はメンバー (共同主催は
 * 先に主催から外す)、作成者と自分自身は外せない。外した記録を残してから所属の行を消す。
 * 2 文を 1 度の `batch()` (トランザクション) にまとめ、消す文は記録が入ったときだけ効く
 * ようにする — 記録の無いまま所属だけが消えると、招待 URL からそのまま戻れてしまう。
 *
 * 出した作品 (`studio_entries`) には触らない (#364 の決定 3)。
 */
export async function removeMember(
  db: D1Database,
  studioId: string,
  actorId: number,
  targetUserId: number,
  now: number
): Promise<boolean> {
  const [, removed] = await db.batch([
    db
      .prepare(
        `INSERT INTO studio_removed_members (studio_id, user_id, removed_by, removed_at)
           SELECT m.studio_id, m.user_id, ?, ? FROM studio_members m
            WHERE m.studio_id = ? AND m.user_id = ? AND m.role = 'member'
              AND m.user_id <> ?
              AND NOT EXISTS (
                SELECT 1 FROM studios o WHERE o.id = m.studio_id AND o.owner_id = m.user_id)
              AND ${IS_HOST}
         ON CONFLICT (studio_id, user_id) DO NOTHING`
      )
      .bind(actorId, now, studioId, targetUserId, actorId, studioId, actorId),
    db
      .prepare(
        `DELETE FROM studio_members
          WHERE studio_id = ? AND user_id = ? AND role = 'member'
            AND EXISTS (
              SELECT 1 FROM studio_removed_members rm
               WHERE rm.studio_id = studio_members.studio_id
                 AND rm.user_id = studio_members.user_id)`
      )
      .bind(studioId, targetUserId),
  ]);

  return (removed?.meta.changes ?? 0) > 0;
}

/**
 * 外した人をメンバーに戻す。戻せたら true、主催でない・外した記録が無ければ false。
 *
 * 所属の行を足してから外した記録を消す (`removeMember` の逆順)。参加した時刻は戻した時刻に
 * なる (外したときに所属の行ごと消しているため)。
 */
export async function restoreMember(
  db: D1Database,
  studioId: string,
  actorId: number,
  targetUserId: number,
  now: number
): Promise<boolean> {
  const [, restored] = await db.batch([
    db
      .prepare(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
           SELECT rm.studio_id, rm.user_id, 'member', ? FROM studio_removed_members rm
            WHERE rm.studio_id = ? AND rm.user_id = ? AND ${IS_HOST}
         ON CONFLICT (studio_id, user_id) DO NOTHING`
      )
      .bind(now, studioId, targetUserId, studioId, actorId),
    db
      .prepare(
        `DELETE FROM studio_removed_members
          WHERE studio_id = ? AND user_id = ?
            AND EXISTS (
              SELECT 1 FROM studio_members m
               WHERE m.studio_id = studio_removed_members.studio_id
                 AND m.user_id = studio_removed_members.user_id)`
      )
      .bind(studioId, targetUserId),
  ]);

  return (restored?.meta.changes ?? 0) > 0;
}

/** 外した人を、外した新しい順に。主催でなければ空。 */
export async function listRemovedMembers(
  db: D1Database,
  studioId: string,
  actorId: number
): Promise<RemovedMember[]> {
  const { results } = await db
    .prepare(
      `SELECT rm.user_id, u.login, u.avatar_url, rm.removed_at
         FROM studio_removed_members rm
         JOIN users u ON u.id = rm.user_id
        WHERE rm.studio_id = ? AND ${IS_HOST}
        ORDER BY rm.removed_at DESC, rm.user_id`
    )
    .bind(studioId, studioId, actorId)
    .all<{
      user_id: number;
      login: string;
      avatar_url: string | null;
      removed_at: number;
    }>();

  return results.map((row) => ({
    userId: row.user_id,
    login: row.login,
    avatarUrl: row.avatar_url,
    removedAt: row.removed_at,
  }));
}

/**
 * ? の利用者が ? のスタジオから外されているか。招待ページが「参加する」の代わりに
 * 主催へ連絡するよう伝えるために使う (参加そのものは INSERT の条件が断る)。
 */
export async function isRemovedFrom(
  db: D1Database,
  studioId: string,
  userId: number
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS removed FROM studio_removed_members
        WHERE studio_id = ? AND user_id = ?`
    )
    .bind(studioId, userId)
    .first<{ removed: number }>();
  return row !== null;
}

// --- コレクション -----------------------------------------------------------

/**
 * コレクションを末尾に足す。主催でなければ null、数が上限なら `CreationLimitError`。
 *
 * 末尾の位置は同じ文の中で求める。引いてから足す 2 手にすると、2 つの画面から同時に
 * 足したときに位置が重なる。
 */
export async function createCollection(
  db: D1Database,
  studioId: string,
  hostId: number,
  input: CollectionInput,
  now: number
): Promise<StudioCollection | null> {
  const row = await db
    .prepare(
      `INSERT INTO studio_collections
         (id, studio_id, title, description, position, deadline_at, draft, hosts_only,
          template_sketch_id, opens_at, close_at_deadline, entry_limit, public_only, share_work,
          stage_id, play_seconds, shown_at, created_at, updated_at)
       SELECT ?, ?, ?, ?, next, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM (SELECT COALESCE(MAX(position) + 1, 0) AS next
                 FROM studio_collections WHERE studio_id = ?)
        WHERE ${IS_HOST} AND ${CREATION_COUNTS.collection} < ?
       RETURNING ${COLLECTION_COLUMNS}`
    )
    .bind(
      generateStudioId(),
      studioId,
      input.title,
      input.description,
      input.deadlineAt,
      input.draft ? 1 : 0,
      input.hostsOnly ? 1 : 0,
      input.templateSketchId,
      input.opensAt,
      input.closeAtDeadline ? 1 : 0,
      input.entryLimit,
      input.publicOnly ? 1 : 0,
      input.shareWork ? 1 : 0,
      input.stageId ?? null,
      input.playSeconds ?? null,
      input.draft ? null : now,
      now,
      now,
      studioId,
      studioId,
      hostId,
      studioId,
      CREATION_LIMITS.collection
    )
    .first<CollectionRow>();
  if (row !== null) return toCollection(row);

  // 作れなかったのは、上限に達していたか、主催でなかったか。主催でない人には数を教えない。
  const hosting = await db
    .prepare(`SELECT 1 AS host WHERE ${IS_HOST}`)
    .bind(studioId, hostId)
    .first();
  if (hosting !== null) await assertCreatable(db, "collection", studioId);
  return null;
}

/**
 * コレクションを書き換える。主催でなければ (そのスタジオのコレクションでなければ)
 * 何も起きず false。
 */
export async function updateCollection(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  input: CollectionInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_collections
          SET title = ?, description = ?, deadline_at = ?, draft = ?, hosts_only = ?,
              template_sketch_id = ?, opens_at = ?, close_at_deadline = ?, entry_limit = ?,
              public_only = ?, share_work = ?,
              stage_id = CASE WHEN ? THEN stage_id ELSE ? END,
              shown_at = CASE WHEN draft = 1 AND ? = 0 THEN COALESCE(shown_at, ?)
                              ELSE shown_at END,
              play_seconds = ?, updated_at = ?
        WHERE id = ? AND studio_id = ? AND ${IS_HOST}`
    )
    .bind(
      input.title,
      input.description,
      input.deadlineAt,
      input.draft ? 1 : 0,
      input.hostsOnly ? 1 : 0,
      input.templateSketchId,
      input.opensAt,
      input.closeAtDeadline ? 1 : 0,
      input.entryLimit,
      input.publicOnly ? 1 : 0,
      input.shareWork ? 1 : 0,
      // 送られていなければ、今の指定を保つ (#1432)。
      input.stageId === undefined ? 1 : 0,
      input.stageId ?? null,
      // 準備中を外した時刻 (#1558)。見えていたものを直しても、見せ直しても変えない。
      input.draft ? 1 : 0,
      now,
      input.playSeconds ?? null,
      now,
      collectionId,
      studioId,
      studioId,
      hostId
    )
    .run();

  return result.meta.changes > 0;
}

/**
 * 主催だけのコレクションを「メンバーに見せる」(#273 / ADR 0055 の決定 2)。主催でなければ
 * 何も起きず false。`hosts_only` を 0 にするだけで、出された作品の行には触らない —
 * 見せた後に編集で隠し直すこともできる。締切では自動で開かない。
 */
export async function revealCollection(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_collections SET hosts_only = 0, updated_at = ?
        WHERE id = ? AND studio_id = ? AND hosts_only = 1 AND ${IS_HOST}`
    )
    .bind(now, collectionId, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 結果を発表する (#533 / ADR 0093 の決定 3)。主催でない・コレクションが無い・発表済みなら
 * 何も起きず false。**同じ UPDATE で `hosts_only` も外す** — 結果を出すのに作品が伏せたままでは
 * 意味が無い。締切や受付の終わりでは自動で発表しない。
 */
export async function publishResults(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_collections
          SET results_published_at = ?, hosts_only = 0, updated_at = ?
        WHERE id = ? AND studio_id = ? AND results_published_at IS NULL
          AND ${IS_HOST}`
    )
    .bind(now, now, collectionId, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 結果を伏せる (押し間違いを戻す — #533)。主催でない・コレクションが無い・未発表なら false。
 * 主催だけ (`hosts_only`) には戻さない (コレクションの編集で付け直せる)。
 */
export async function unpublishResults(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_collections
          SET results_published_at = NULL, updated_at = ?
        WHERE id = ? AND studio_id = ? AND results_published_at IS NOT NULL
          AND ${IS_HOST}`
    )
    .bind(now, collectionId, studioId, studioId, hostId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 出された作品に印を付ける・外す (#533 / ADR 0093)。`award` が null なら外す。
 *
 * 付けられるのは主催が、メンバーの出した行 (`kind = 'entry'`) にだけ (`canAward`) — UPDATE の
 * 条件に入れる (ピックは表の CHECK でも断る)。主催でない・行が無い・ピックは、どれも false。
 * アーカイブの後も付けられる (審査がアーカイブの後になることがある)。
 */
export async function setEntryAward(
  db: D1Database,
  studioId: string,
  collectionId: string,
  sketchId: string,
  hostId: number,
  award: EntryAward | null
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE studio_entries SET award = ?, award_rank = ?
        WHERE collection_id = ? AND sketch_id = ? AND kind = 'entry'
          AND EXISTS (
            SELECT 1 FROM studio_collections c
             WHERE c.id = studio_entries.collection_id AND c.studio_id = ?)
          AND ${IS_HOST}`
    )
    .bind(
      award?.label ?? null,
      award?.rank ?? null,
      collectionId,
      sketchId,
      studioId,
      studioId,
      hostId
    )
    .run();

  return result.meta.changes > 0;
}

/**
 * 並べ替える。`orderedIds` の順に position を 0 から振り直す。主催でなければ false。
 *
 * そのスタジオのコレクションでない ID は何も動かさない (`studio_id` を条件に含める)。
 * 1 度の `batch()` にまとめ、途中で落ちて位置が半端に重なる状態を残さない。
 */
export async function reorderCollections(
  db: D1Database,
  studioId: string,
  hostId: number,
  orderedIds: readonly string[],
  now: number
): Promise<boolean> {
  const role = await getMembershipRole(db, studioId, hostId);
  if (role !== "host") return false;

  await db.batch(
    orderedIds.map((id, index) =>
      db
        .prepare(
          `UPDATE studio_collections SET position = ?, updated_at = ?
            WHERE id = ? AND studio_id = ? AND ${IS_HOST}`
        )
        .bind(index, now, id, studioId, studioId, hostId)
    )
  );
  return true;
}

/**
 * コレクションの中の作品の並び (#1417) と長さ (#1435) を変える。`order` の順に position を
 * 0 から振り、含まれない行の position は外す (後ろへ、今までの並びで付く)。空の配列なら元の並びに
 * 戻り、null なら並びに触らない。長さは `seconds` にある作品だけを変える。`program` (#1112) は
 * 今回映す作品で、null なら全部、undefined なら今のまま。
 * 主催でなければ・そのスタジオのコレクションでなければ・行が 1 つも無ければ false。
 *
 * 出した時刻・版・種類には触らない。1 度の `batch()` で書くので、半端な並びは残らない。
 */
export async function arrangeEntries(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  { order, seconds, program }: EntryArrangement
): Promise<boolean> {
  const orderJson = order === null ? null : JSON.stringify(order);
  const secondsJson = JSON.stringify(seconds);
  const programJson = JSON.stringify(program ?? []);
  const entries = db
    .prepare(
      `UPDATE studio_entries
          SET position = CASE WHEN ? IS NULL THEN position
                              ELSE (SELECT j.key FROM json_each(?) j
                                     WHERE j.value = studio_entries.sketch_id) END,
              play_seconds = CASE WHEN sketch_id IN (SELECT key FROM json_each(?))
                                  THEN (SELECT j.value FROM json_each(?) j
                                         WHERE j.key = studio_entries.sketch_id)
                                  ELSE play_seconds END,
              in_program = CASE WHEN ? THEN in_program
                                ELSE sketch_id IN (SELECT value FROM json_each(?)) END
        WHERE collection_id = ?
          AND EXISTS (SELECT 1 FROM studio_collections c
                       WHERE c.id = studio_entries.collection_id
                         AND c.studio_id = ?)
          AND ${IS_HOST}`
    )
    .bind(
      orderJson,
      orderJson,
      secondsJson,
      secondsJson,
      program === undefined ? 1 : 0,
      programJson,
      collectionId,
      studioId,
      studioId,
      hostId
    );
  const collection = db
    .prepare(
      `UPDATE studio_collections SET program_chosen = ?
        WHERE id = ? AND studio_id = ? AND ${IS_HOST}`
    )
    .bind(program == null ? 0 : 1, collectionId, studioId, studioId, hostId);
  const [arranged] = await db.batch(
    program === undefined ? [entries] : [entries, collection]
  );
  return (arranged?.meta.changes ?? 0) > 0;
}

/**
 * 上演の案内と、実際に映した作品を書き換える (#1451)。主催でなければ・そのスタジオの
 * コレクションでなければ、何も変えずに false。
 */
export async function setCollectionShow(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  { show, shown }: ShowChange
): Promise<boolean> {
  const [changed] = await db.batch([
    db
      .prepare(
        `UPDATE studio_collections SET show = ?
          WHERE id = ? AND studio_id = ? AND ${IS_HOST}`
      )
      .bind(
        show === null ? null : JSON.stringify(show),
        collectionId,
        studioId,
        studioId,
        hostId
      ),
    db
      .prepare(
        `UPDATE studio_entries
            SET shown = sketch_id IN (SELECT value FROM json_each(?))
          WHERE collection_id = ?
            AND EXISTS (SELECT 1 FROM studio_collections c
                         WHERE c.id = studio_entries.collection_id
                           AND c.studio_id = ?)
            AND ${IS_HOST}`
      )
      .bind(JSON.stringify(shown), collectionId, studioId, studioId, hostId),
  ]);
  return (changed?.meta.changes ?? 0) > 0;
}

/** 作品 1 つの、ステージに映すときの決め方 (#1439)。null は決めない。 */
export interface EntryShowing {
  readonly mapping: string | null;
  readonly fit: CastFitMode | null;
}

/**
 * `showings` に挙げた作品の映し方を変える (#1439)。コレクションに指定したステージのマッピングだけを
 * 選べる。主催でない・コレクションが違う・選べないマッピングがある、はどれも何も変えずに false。
 */
export async function setEntryShowings(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number,
  showings: Readonly<Record<string, EntryShowing>>
): Promise<boolean> {
  const json = JSON.stringify(showings);
  const result = await db
    .prepare(
      `UPDATE studio_entries
          SET (mapping_id, fit) =
              (SELECT j.value ->> 'mapping', j.value ->> 'fit' FROM json_each(?) j
                WHERE j.key = studio_entries.sketch_id)
        WHERE collection_id = ?
          AND sketch_id IN (SELECT key FROM json_each(?))
          AND EXISTS (SELECT 1 FROM studio_collections c
                       WHERE c.id = studio_entries.collection_id
                         AND c.studio_id = ?
                         AND NOT EXISTS (
                           SELECT 1 FROM json_each(?) j
                            WHERE j.value ->> 'mapping' IS NOT NULL
                              AND NOT EXISTS (
                                SELECT 1 FROM cast_mappings m
                                 WHERE m.id = j.value ->> 'mapping'
                                   AND m.stage_id = c.stage_id)))
          AND ${IS_HOST}`
    )
    .bind(json, collectionId, json, studioId, json, studioId, hostId)
    .run();
  return result.meta.changes > 0;
}

/**
 * コレクションを消す。中に出された作品の行も一緒に消える (作品そのものは消えない)。
 * 主催でなければ (そのスタジオのコレクションでなければ) 何も起きず false。
 *
 * 出された作品の行を先に消す。外部キーの参照元が残ったまま親を消さないため。
 */
export async function deleteCollection(
  db: D1Database,
  studioId: string,
  collectionId: string,
  hostId: number
): Promise<boolean> {
  const ownedCollection = `SELECT c.id FROM studio_collections c
      JOIN studio_members hm ON hm.studio_id = c.studio_id
      JOIN studios hs ON hs.id = c.studio_id AND hs.deleted_at IS NULL
     WHERE c.id = ? AND c.studio_id = ? AND hm.user_id = ? AND hm.role = 'host'`;

  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM studio_entries WHERE collection_id IN (${ownedCollection})`
      )
      .bind(collectionId, studioId, hostId),
    db
      .prepare(
        `DELETE FROM studio_collections WHERE id IN (${ownedCollection})`
      )
      .bind(collectionId, studioId, hostId),
  ]);

  return (results[1]?.meta.changes ?? 0) > 0;
}

// --- 作品を出す ---------------------------------------------------------------

/** 作品を出せるかの判定 (`access.ts` の `canAddEntry`) に要る、出し先の状態と自分の立場。 */
export interface EntryContext {
  readonly studioId: string;
  readonly role: StudioRole;
  readonly studioArchivedAt: number | null;
  readonly collectionDraft: boolean;
  readonly deadlineAt: number | null;
  /** 受付の開始 (#530)。`receivingState` に渡す。 */
  readonly opensAt: number | null;
  /** 締切で受付を止めるか (#530)。 */
  readonly closeAtDeadline: boolean;
  /** 1 人が出せる作品の数の上限 (#531)。null は無制限。 */
  readonly entryLimit: number | null;
  /** 引いた人がこのコレクションに出している作品 (entry) の数。主催のピックは数えない。 */
  readonly ownEntries: number;
  /** 渡した作品がこのコレクションに置かれているか (出し直しは上限に数えない)。 */
  readonly entered: boolean;
  /** 公開作品だけを受け付けるか (#532)。 */
  readonly publicOnly: boolean;
  /** 出し先のスタジオの見える範囲。出した作品が外から見えるかの案内に使う。 */
  readonly visibility: StudioVisibility;
  /** 主催が Gist をまとめて取得できるスタジオか (#446)。告知を見せずに出すのを断るのに使う。 */
  readonly gistClone: boolean;
}

/**
 * 出し先を引く。所属していなければ (コレクションが無いのと同じく) null。
 *
 * `sketchId` は出そうとしている (外そうとしている) 作品。置かれているか (`entered`) を返す。
 * 作品が決まっていなければ null で、`entered` は false。
 */
export async function getEntryContext(
  db: D1Database,
  collectionId: string,
  userId: number,
  sketchId: string | null
): Promise<EntryContext | null> {
  const row = await db
    .prepare(
      `SELECT c.studio_id, m.role, st.archived_at, st.visibility, st.gist_clone,
              c.draft, c.deadline_at, c.opens_at, c.close_at_deadline, c.entry_limit,
              c.public_only,
              (SELECT COUNT(*) FROM studio_entries x
                WHERE x.collection_id = c.id AND x.kind = 'entry' AND x.added_by = m.user_id)
                AS own_entries,
              EXISTS (SELECT 1 FROM studio_entries y
                       WHERE y.collection_id = c.id AND y.sketch_id = ?) AS entered
         FROM studio_collections c
         JOIN studios st ON st.id = c.studio_id
         JOIN studio_members m ON m.studio_id = c.studio_id AND m.user_id = ?
        WHERE c.id = ? AND st.deleted_at IS NULL`
    )
    .bind(sketchId, userId, collectionId)
    .first<{
      studio_id: string;
      role: string;
      archived_at: number | null;
      visibility: string;
      gist_clone: number;
      draft: number;
      deadline_at: number | null;
      opens_at: number | null;
      close_at_deadline: number;
      entry_limit: number | null;
      own_entries: number;
      entered: number;
      public_only: number;
    }>();

  if (row === null) return null;
  return {
    studioId: row.studio_id,
    role: row.role as StudioRole,
    studioArchivedAt: row.archived_at,
    collectionDraft: row.draft === 1,
    deadlineAt: row.deadline_at,
    opensAt: row.opens_at,
    closeAtDeadline: row.close_at_deadline === 1,
    entryLimit: row.entry_limit,
    ownEntries: row.own_entries,
    entered: row.entered === 1,
    publicOnly: row.public_only === 1,
    visibility: row.visibility as StudioVisibility,
    gistClone: row.gist_clone === 1,
  };
}

export interface EntryInput {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly addedBy: number;
  /** 出す版。自分の作品なら p5stage に保存済みの最後の版 (`latestSavedRevision` — #1188)。 */
  readonly revision: string;
  readonly kind: EntryKind;
  /**
   * スタジオのページでコードを隠すか (#273)。付けられるか (主催のピックで限定公開か) は
   * 呼び出し側が `canHideCode` で見る。ピックだけという約束は表の CHECK でも守る。
   */
  readonly hideCode: boolean;
  /**
   * 出す画面が「主催が Gist をまとめて取得できる」告知を見せたか (#446 / ADR 0087)。
   * 見せていなければ、スタジオの設定がオンでも取得の対象にしない。
   */
  readonly gistCloneNotice: boolean;
}

/**
 * 作品を出す / 出し直す。書けたら true。
 *
 * 呼び出し側は先に `canAddEntry` で許すか・何として置くかを決めておく。ここでは守りの
 * 最後の線として、出す人が所属していること・受付を閉じていないこと・準備中の
 * コレクションなら主催であることを文の中で確かめる。
 *
 * 出した時点でスタジオが members 以外だったか (`exposed` — `access.ts` の `entryExposure`) を
 * **同じ文の中で**スタジオの今の範囲から決める。引いてから書く 2 手にすると、その間に主催が
 * 範囲を変えたときに食い違う。出し直しでも記録し直す (ADR 0043 の決定 6)。
 *
 * 出した時点でスタジオの Gist の取得の設定がオンだったか (`gist_clone` — #446 / ADR 0087) も
 * 同じ文の中で決める。メンバーが出した作品 (entry) で、**出す画面が告知を見せていて**
 * (`gistCloneNotice`)、今の設定がオンのときだけ 1。主催のピックは常に 0 (作者が告知を
 * 見ていない)。画面を開いた後に主催が設定をオンにしても、告知を見ていない出し方は 1 に
 * ならない。出し直せば、そのときの設定と告知で記録し直す。
 *
 * 受付の期間 (#530 / ADR 0089) も同じ文で守る: メンバーは受付の開始より前と、締切で受付を
 * 止めたコレクションの締切後には出せない (出し直しも)。主催のピックは縛らない
 * (`access.ts` の `receivingState` / `canAddEntry` と同じ規則)。
 *
 * 1 人が出せる作品の数の上限 (#531 / ADR 0091) も同じ文の中で数えて守る: メンバーが新しい
 * 作品を出すとき、出した本人の entry の数が上限に達していれば書かない。置かれている作品の
 * 出し直しは数えない。D1 は文を 1 つずつ流すので、同じ人の 2 つの出す操作が並んでも越えない。
 *
 * 公開作品だけのコレクション (#532 / ADR 0092) では、メンバーは公開の作品しか出せない (出し直しも)。
 * 作品の公開範囲も同じ文の中で引く。
 *
 * 出し直しは時刻と版の上書き (締切後の出し直しは締切後になる)。**種類が違う置き直しは
 * しない** — メンバーが出した作品を主催がピックとして置き直すと、出した記録 (時刻・
 * 締切後の目印) がピックに化けて消えるため。種類が食い違えば false を返し、呼び出し側が断る。
 */
export async function upsertEntry(
  db: D1Database,
  input: EntryInput,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO studio_entries
         (collection_id, sketch_id, added_by, added_at, added_revision, kind, exposed, hide_code,
          gist_clone)
       SELECT c.id, ?, ?, ?, ?, ?, st.visibility <> 'members', ?,
              CASE WHEN ? = 'entry' AND ? = 1 THEN st.gist_clone ELSE 0 END
         FROM studio_collections c
         JOIN studios st ON st.id = c.studio_id
         JOIN studio_members m ON m.studio_id = c.studio_id AND m.user_id = ?
        WHERE c.id = ? AND st.archived_at IS NULL AND st.deleted_at IS NULL
          AND (c.draft = 0 OR m.role = 'host')
          AND (m.role = 'host' OR (${RECEIVING_STARTED} AND ${RECEIVING_NOT_CLOSED}))
          AND (m.role = 'host' OR c.entry_limit IS NULL
               OR EXISTS (SELECT 1 FROM studio_entries y
                           WHERE y.collection_id = c.id AND y.sketch_id = ?)
               OR (SELECT COUNT(*) FROM studio_entries x
                    WHERE x.collection_id = c.id AND x.kind = 'entry'
                      AND x.added_by = m.user_id) < c.entry_limit)
          AND (m.role = 'host' OR c.public_only = 0
               OR EXISTS (SELECT 1 FROM sketches s
                           WHERE s.id = ? AND s.visibility = 'public'))
       ON CONFLICT (collection_id, sketch_id) DO UPDATE
          SET added_by = excluded.added_by,
              added_at = excluded.added_at,
              added_revision = excluded.added_revision,
              exposed = excluded.exposed,
              hide_code = excluded.hide_code,
              gist_clone = excluded.gist_clone
        WHERE studio_entries.kind = excluded.kind`
    )
    .bind(
      input.sketchId,
      input.addedBy,
      now,
      input.revision,
      input.kind,
      input.hideCode ? 1 : 0,
      input.kind,
      input.gistCloneNotice ? 1 : 0,
      input.addedBy,
      input.collectionId,
      now,
      now,
      input.sketchId,
      input.sketchId
    )
    .run();

  return result.meta.changes > 0;
}

/**
 * 出した作品を外す。外せたら true。
 *
 * 規則は `access.ts` の `canWithdraw` と同じ: 所属していて受付を閉じていないこと、
 * メンバーは自分が出したもので、締切で受付を止めたコレクションの締切後でないこと (#530)、
 * 主催は誰のものでも。
 */
export async function deleteEntry(
  db: D1Database,
  collectionId: string,
  sketchId: string,
  actorId: number,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `DELETE FROM studio_entries
        WHERE collection_id = ? AND sketch_id = ?
          AND EXISTS (
            SELECT 1 FROM studio_collections c
              JOIN studios st ON st.id = c.studio_id
              JOIN studio_members m ON m.studio_id = c.studio_id AND m.user_id = ?
             WHERE c.id = studio_entries.collection_id
               AND st.archived_at IS NULL AND st.deleted_at IS NULL
               AND (m.role = 'host'
                    OR (studio_entries.added_by = ? AND ${RECEIVING_NOT_CLOSED})))`
    )
    .bind(collectionId, sketchId, actorId, actorId, now)
    .run();

  return result.meta.changes > 0;
}

// --- スタジオページ -----------------------------------------------------------

/** 出された作品 1 件と、並べるための作品。 */
export interface StudioPageEntry {
  readonly entry: StudioEntry;
  readonly sketch: SketchWithOwner;
  /** 締切の後に出されたか (`isAfterDeadline`)。pick には付けない。 */
  readonly afterDeadline: boolean;
  /**
   * 主催が付けた印 (#533 / ADR 0093)。**見せない人には null** — 結果を発表するまでは
   * 主催にだけ返す (`awardsShown`)。
   */
  readonly award: EntryAward | null;
  /**
   * 感想の数 (#535 / ADR 0120 — 処分中は数えない)。**所属者にだけ数を入れ、非所属者には
   * null** — 外に開いたスタジオでも、所属者の間のやり取りは件数も外に出さない。
   */
  readonly feedbackCount: number | null;
  /** 主催が並べ替えた行か (#1417)。並べ替えの後に出された行は false で、その後ろに付く。 */
  readonly placed: boolean;
  /** 順に見せるときの、この作品だけの長さ (秒。#1435)。null はコレクションの間隔に従う。 */
  readonly playSeconds: number | null;
  /** ステージに映すときの、マッピングの ID と大きさの合わせ方 (#1439)。null は決めていない。 */
  readonly mappingId: string | null;
  readonly fit: CastFitMode | null;
  /** 今回映すか (#1112)。主催でなければいつも true (`programChosen`)。 */
  readonly inProgram: boolean;
  /** 上演で実際に映したと、主催が書いたか (#1451)。 */
  readonly shown: boolean;
}

/** スタジオのページに出す雛形 (#276 / ADR 0060)。 */
export interface StudioPageTemplate {
  readonly sketch: SketchWithOwner;
  /** 作品が削除された (tombstone — ADR 0026)。題名は空になっている。 */
  readonly deleted: boolean;
  /** Gist が消えて凍結した。 */
  readonly frozen: boolean;
}

export interface StudioPageCollection {
  readonly collection: StudioCollection;
  /** 主催が並べ替えた順。並べ替えていない行はその後ろに、ピックを先に、出された古い順。 */
  readonly entries: readonly StudioPageEntry[];
  /**
   * 今回映す作品を選んであるか (#1112)。**主催でない人にはいつも false** — 発表前の審査の結果を
   * 選び方から読み取れないようにするため。
   */
  readonly programChosen: boolean;
  /**
   * 雛形。無ければ null。**所属者にだけ返す** — URL を知る人にも見せるスタジオで、
   * 限定公開の雛形を所属の外へ出さないため (`canStartFromTemplate` と同じ考え)。
   */
  readonly template: StudioPageTemplate | null;
}

/**
 * スタジオの所属者 (主催・メンバー) のライブ中の公開作品を、ライブの新しい順に (#534 / ADR 0090)。
 *
 * スタジオのページの「いま書いています」の元。条件はトップの棚 (`listLiveSketches`) と
 * 同じ断片 (`LIVE_SKETCH_CONDITION`) に、所属の行との結びを足すだけ。限定公開の作品は
 * そもそもライブにならない (ADR 0037 決定 5)。
 *
 * **スタジオに関わる作品 (出した作品・雛形からの派生) に絞るのは呼ぶ側** (`studios/live.ts`)。
 * 見ている人に見えるコレクション (準備中・主催だけ) で絞る判断はページが済ませているので、
 * それを使い回す。ここで絞ると見える範囲の規則を SQL にもう一度書くことになる。
 *
 * 読むのは部分インデックス `sketches_live` (ライブ中の行だけ) から始めるので、作品が
 * 何件あっても数件しか読まない。
 */
export async function listMemberLiveSketches(
  db: D1Database,
  studioId: string,
  limit: number
): Promise<SketchWithOwner[]> {
  // 公開のライブとスタジオの所属者にだけ見せるライブ (#858 / ADR 0131) を、それぞれの
  // 部分インデックス (`sketches_live`・`sketches_studio_live`) から引いて合わせる。1 つの WHERE に
  // OR で並べると、どちらの索引にも乗らないことがある。
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                s.live_since AS live_order
           FROM sketches s
           JOIN users u ON u.id = s.owner_id
           JOIN studio_members m ON m.studio_id = ? AND m.user_id = s.owner_id
          WHERE ${LIVE_SKETCH_CONDITION}
         UNION ALL
         SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                s.studio_live_since AS live_order
           FROM sketches s
           JOIN users u ON u.id = s.owner_id
           JOIN studio_members m ON m.studio_id = ? AND m.user_id = s.owner_id
          WHERE ${STUDIO_LIVE_SKETCH_CONDITION}
       )
        ORDER BY live_order DESC, id
        LIMIT ?`
    )
    .bind(studioId, studioId, limit)
    .all<SketchWithOwnerRow>();
  return results.map(toSketchWithOwner);
}

/** スタジオページ (`/studios/[id]`) に要るものを一括で。 */
export interface StudioPage {
  readonly studio: Studio;
  /** 見ている人の立場。所属していない (未ログインも) なら null — unlisted のときだけ返る。 */
  readonly role: StudioRole | null;
  /**
   * 見ている人が主催に外された人か (#364)。外された人は参加し直せないので、「参加する」の
   * 代わりに主催へ連絡するよう伝える。
   */
  readonly removed: boolean;
  /** 招待 URL の鍵。主催にだけ返し、それ以外には null。 */
  readonly inviteToken: string | null;
  /**
   * 主催が先、その後は参加の古い順。**非所属者には主催だけ**を返す — members の間に
   * 参加した人の名前が、範囲を広げたことで外に出ないように (作品の `exposed` と同じ考え)。
   */
  readonly members: readonly StudioMember[];
  /** メンバー (主催を除く) の人数。非所属者にも人数だけは見せる。 */
  readonly memberCount: number;
  /** その立場に見えるコレクションだけ (`visibleCollections`)。 */
  readonly collections: readonly StudioPageCollection[];
}

/**
 * コレクションの作品を元に、その人が保存してある作品 (元の作品の ID → 自分の作品の ID)。
 * 同じ作品から複数作っていれば、最後に触ったもの (#1425)。
 */
export async function ownSketchesFromCollection(
  db: D1Database,
  ownerId: number,
  collectionId: string
): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT id, forked_from_sketch_id AS source FROM sketches
        WHERE owner_id = ? AND deleted_at IS NULL AND gist_deleted_at IS NULL
          AND gist_id IS NOT NULL
          AND forked_from_sketch_id IN
              (SELECT sketch_id FROM studio_entries WHERE collection_id = ?)
        ORDER BY updated_at`
    )
    .bind(ownerId, collectionId)
    .all<{ id: string; source: string }>();
  return new Map(results.map(({ id, source }) => [source, id]));
}

/**
 * スタジオページを読む。見られなければ null — 呼び出し側は 404 に倒す。
 *
 * 立場と見える範囲を確かめてから (`canViewStudio`) 中身を読む。members のスタジオは
 * 所属者にだけ、unlisted のスタジオは誰にでも (未ログインにも) 返す。中身の 3 つの
 * 問い合わせは 1 度の `batch()` で送る。準備中のコレクションとその中の作品は主催にしか、
 * members の間に出された限定公開の作品は所属者にしか返さない (`isEntryVisible`)。
 * 削除した作品 (tombstone — ADR 0026) は一覧に出さない。
 */
export async function loadStudioPage(
  db: D1Database,
  studioId: string,
  viewerId: number | null
): Promise<StudioPage | null> {
  // 未ログインは user_id に当たらない値で引く (所属の行が無い = 非所属者)。
  const head = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS}, st.invite_token, m.role AS role,
              rm.user_id IS NOT NULL AS removed
         FROM studios st
         LEFT JOIN studio_members m ON m.studio_id = st.id AND m.user_id = ?
         LEFT JOIN studio_removed_members rm
           ON rm.studio_id = st.id AND rm.user_id = ?
        WHERE st.id = ? AND st.deleted_at IS NULL`
    )
    .bind(viewerId, viewerId, studioId)
    .first<
      StudioRow & { invite_token: string; role: string | null; removed: number }
    >();

  if (head === null) return null;
  const role = head.role as StudioRole | null;
  const studio = toStudio(head);
  if (!canViewStudio(role, studio.visibility)) return null;
  /**
   * 運営が制限したスタジオ (#529) の説明文は、主催以外には返さない。ページは誰に対しても
   * 描かない (`studioDescriptionsShown`) が、主催にはコレクションの編集ダイアログの原文として
   * 要る。主催以外には HTML に出る前の段で落とし、描き忘れても漏れないようにする。
   */
  const concealDescriptions =
    !studioDescriptionsShown(studio.moderationHold) && role !== "host";

  const [members, collections, entries, templates] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT m.user_id, u.login, u.avatar_url, m.role, m.joined_at,
                m.display_name
           FROM studio_members m
           JOIN users u ON u.id = m.user_id
          WHERE m.studio_id = ?
          ORDER BY m.role = 'host' DESC, m.joined_at, m.user_id`
      )
      .bind(studioId),
    db
      .prepare(
        `SELECT ${COLLECTION_COLUMNS} FROM studio_collections
          WHERE studio_id = ?
          ORDER BY position, created_at, id`
      )
      .bind(studioId),
    db
      .prepare(
        `SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                e.collection_id AS entry_collection_id,
                e.added_by AS entry_added_by,
                e.added_at AS entry_added_at,
                e.added_revision AS entry_added_revision,
                e.kind AS entry_kind,
                e.exposed AS entry_exposed,
                e.hide_code AS entry_hide_code,
                e.award AS entry_award,
                e.award_rank AS entry_award_rank,
                e.position AS entry_position,
                e.play_seconds AS entry_play_seconds,
                e.mapping_id AS entry_mapping_id,
                e.fit AS entry_fit,
                e.in_program AS entry_in_program,
                e.shown AS entry_shown
           FROM studio_entries e
           JOIN studio_collections c ON c.id = e.collection_id
           JOIN sketches s ON s.id = e.sketch_id
           JOIN users u ON u.id = s.owner_id
          WHERE c.studio_id = ? AND s.deleted_at IS NULL
          ORDER BY e.position IS NULL, e.position,
                   e.kind = 'pick' DESC, e.added_at, e.sketch_id`
      )
      .bind(studioId),
    // 雛形は削除されても (tombstone) 返す。ページは「削除されました」と出す。
    db
      .prepare(
        `SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                c.id AS template_collection_id,
                s.deleted_at AS template_deleted_at
           FROM studio_collections c
           JOIN sketches s ON s.id = c.template_sketch_id
           JOIN users u ON u.id = s.owner_id
          WHERE c.studio_id = ?`
      )
      .bind(studioId),
  ]);

  const rows = (collections?.results ?? []) as CollectionRow[];
  const visible = visibleCollections(
    role,
    studio.visibility,
    rows.map(toCollection)
  );
  const chosenPrograms = new Set(
    role === "host"
      ? rows.filter((row) => row.program_chosen === 1).map(({ id }) => id)
      : []
  );

  const byCollection = new Map<string, StudioPageEntry[]>(
    visible.map((collection) => [collection.id, []])
  );
  // 感想の数 (#535)。所属者にだけ引く。並ぶ行は下で見える行に絞られるので、数えた行の
  // うち読めない行の数が漏れることは無い (`feedbackAccess` の読める = 行が見える所属者)。
  const feedbackCounts =
    role === null ? null : await countFeedbackByEntry(db, studioId);
  const deadlines = new Map(visible.map((c) => [c.id, c.deadlineAt]));
  const hostsOnly = new Map(visible.map((c) => [c.id, c.hostsOnly]));
  // 印を見せるコレクション (#533)。見せない人には印を null にして返し、並びも変えない。
  const showAwards = new Map(
    visible.map((c) => [c.id, awardsShown(role, c.resultsPublishedAt)])
  );

  for (const row of (entries?.results ?? []) as EntryRow[]) {
    // 見えないコレクションに出された作品はここで落とす (Map にキーが無い)。
    const list = byCollection.get(row.entry_collection_id);
    if (list === undefined) continue;
    const sketch = toSketchWithOwner(row);
    const exposed = row.entry_exposed === 1;
    const kind = row.entry_kind as EntryKind;
    // 主催だけのコレクションでほかの人が出した作品と、members の間に出された限定公開の
    // 作品 (非所属者に) はここで落とす。HTML に出る前に (カードの href もサムネイルも)。
    if (
      !isEntryShown(
        role,
        viewerId,
        hostsOnly.get(row.entry_collection_id) ?? false,
        {
          kind,
          addedBy: row.entry_added_by,
          exposed,
          sketchVisibility: sketch.visibility,
        }
      )
    ) {
      continue;
    }
    list.push({
      entry: {
        collectionId: row.entry_collection_id,
        sketchId: row.id,
        addedBy: row.entry_added_by,
        addedAt: row.entry_added_at,
        addedRevision: row.entry_added_revision,
        kind,
        exposed,
        hideCode: row.entry_hide_code === 1,
      },
      sketch,
      afterDeadline:
        kind === "entry" &&
        isAfterDeadline(
          row.entry_added_at,
          deadlines.get(row.entry_collection_id) ?? null
        ),
      award:
        showAwards.get(row.entry_collection_id) === true &&
        row.entry_award !== null &&
        row.entry_award_rank !== null
          ? { label: row.entry_award, rank: row.entry_award_rank }
          : null,
      feedbackCount:
        feedbackCounts === null
          ? null
          : (feedbackCounts.get(
              feedbackCountKey(row.entry_collection_id, row.id)
            ) ?? 0),
      placed: row.entry_position !== null,
      playSeconds: row.entry_play_seconds,
      mappingId: row.entry_mapping_id,
      fit: row.entry_fit as CastFitMode | null,
      inProgram:
        !chosenPrograms.has(row.entry_collection_id) ||
        row.entry_in_program === 1,
      shown: row.entry_shown === 1,
    });
  }
  // 印の順に先頭へ。印を見せない人のリストは印がどれも null なので、並びは変わらない。
  for (const [collectionId, list] of byCollection) {
    byCollection.set(collectionId, orderByAward(list));
  }

  const roster = ((members?.results ?? []) as MemberRow[]).map(toMember);

  const templateOf = new Map<string, StudioPageTemplate>();
  if (role !== null) {
    for (const row of (templates?.results ?? []) as (SketchWithOwnerRow & {
      template_collection_id: string;
      template_deleted_at: number | null;
    })[]) {
      const sketch = toSketchWithOwner(row);
      templateOf.set(row.template_collection_id, {
        sketch,
        deleted: row.template_deleted_at !== null,
        frozen: sketch.gistDeletedAt !== null,
      });
    }
  }

  return {
    studio: concealDescriptions ? { ...studio, description: "" } : studio,
    role,
    removed: head.removed === 1,
    inviteToken: role === "host" ? head.invite_token : null,
    // 名乗った名前は所属者にだけ返す (ADR 0082 の決定 2)。非所属者には主催の login だけ。
    members: memberNamesVisible(role)
      ? roster
      : roster
          .filter((member) => member.role === "host")
          .map((member) => ({ ...member, displayName: null })),
    memberCount: roster.filter((member) => member.role === "member").length,
    collections: visible.map((collection) => ({
      collection: concealDescriptions
        ? {
            ...collection,
            description: "",
            show: collection.show && { ...collection.show, venue: "" },
          }
        : collection,
      entries: byCollection.get(collection.id) ?? [],
      programChosen: chosenPrograms.has(collection.id),
      template: templateOf.get(collection.id) ?? null,
    })),
  };
}

/** スタジオの提出状況 (#1333 / ADR 1333)。主催だけが読む。 */
export interface StudioSubmissions {
  readonly studio: Studio;
  /** 準備中を除いたコレクション。並びの順。 */
  readonly collections: readonly SubmissionCollection[];
  /** 今のメンバー (主催を除く)。 */
  readonly members: readonly SubmissionPerson[];
  readonly submissions: readonly Submission[];
  /** `SUBMISSION_LIMIT` を超えたので、新しいものだけを返した。 */
  readonly truncated: boolean;
}

/**
 * スタジオの提出状況を読む。主催でなければ null — 呼び出し側は 404 に倒す。
 *
 * 準備中のコレクションにはメンバーが出せないので入れない。主催のピックと、削除した作品
 * (tombstone) は提出に数えない。外れた人の提出は、名前なしで返す (名前は所属の行と一緒に
 * 消えている — ADR 0082 の決定 4)。
 */
export async function loadStudioSubmissions(
  db: D1Database,
  studioId: string,
  viewerId: number
): Promise<StudioSubmissions | null> {
  const head = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS} FROM studios st WHERE st.id = ? AND ${IS_HOST}`
    )
    .bind(studioId, studioId, viewerId)
    .first<StudioRow>();
  if (head === null) return null;

  const [collections, members, entries] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT id, title, deadline_at FROM studio_collections
          WHERE studio_id = ? AND draft = 0 ORDER BY position, id`
      )
      .bind(studioId),
    db
      .prepare(
        `SELECT m.user_id, u.login, m.display_name, 1 AS belongs FROM studio_members m
           JOIN users u ON u.id = m.user_id
          WHERE m.studio_id = ? AND m.role = 'member'`
      )
      .bind(studioId),
    db
      .prepare(
        `SELECT e.collection_id, e.sketch_id, e.added_at, s.title,
                e.added_by AS user_id, u.login, m.display_name,
                m.user_id IS NOT NULL AS belongs
           FROM studio_collections c
           JOIN studio_entries e ON e.collection_id = c.id
           JOIN sketches s ON s.id = e.sketch_id
           JOIN users u ON u.id = e.added_by
           LEFT JOIN studio_members m
             ON m.studio_id = c.studio_id AND m.user_id = e.added_by
          WHERE c.studio_id = ? AND c.draft = 0 AND e.kind = 'entry'
            AND s.deleted_at IS NULL
          ORDER BY e.added_at DESC, e.sketch_id LIMIT ?`
      )
      .bind(studioId, SUBMISSION_LIMIT + 1),
  ]);

  interface PersonRow {
    readonly user_id: number;
    readonly login: string;
    readonly display_name: string | null;
    readonly belongs: number;
  }
  const toPerson = (row: PersonRow): SubmissionPerson => ({
    userId: row.user_id,
    login: row.login,
    name: row.display_name,
    belongs: row.belongs === 1,
  });
  const entryRows = (entries?.results ?? []) as (PersonRow & {
    readonly collection_id: string;
    readonly sketch_id: string;
    readonly added_at: number;
    readonly title: string;
  })[];

  return {
    studio: toStudio(head),
    collections: (
      (collections?.results ?? []) as {
        readonly id: string;
        readonly title: string;
        readonly deadline_at: number | null;
      }[]
    ).map((row) => ({
      id: row.id,
      title: row.title,
      deadlineAt: row.deadline_at,
    })),
    members: ((members?.results ?? []) as PersonRow[]).map(toPerson),
    submissions: entryRows.slice(0, SUBMISSION_LIMIT).map((row) => ({
      collectionId: row.collection_id,
      person: toPerson(row),
      sketchId: row.sketch_id,
      title: row.title,
      addedAt: row.added_at,
    })),
    truncated: entryRows.length > SUBMISSION_LIMIT,
  };
}

/** 進み具合に並べる作品の数。作品ごとに版の一覧を引くので、問い合わせの数に上限を置く。 */
export const PROGRESS_ENTRY_LIMIT = 100;

/** 進み具合の 1 行 (出された作品 1 つ)。 */
export interface ProgressEntry {
  readonly entry: StudioEntry;
  readonly sketch: SketchWithOwner;
  /** 出した人の login。 */
  readonly addedByLogin: string;
  /**
   * 出した人がこのスタジオで名乗った名前 (ADR 0082)。名乗っていない・もう所属して
   * いなければ null。進み具合は主催だけのページなので、所属者に見せる範囲に収まる。
   */
  readonly addedByName: string | null;
  /**
   * 出した人が今このスタジオのメンバー (主催でない) か。名乗っていない人を主催に
   * 見分けて出すのは今のメンバーだけ (外した人・主催には出さない — 名簿と同じ)。
   */
  readonly addedByMember: boolean;
  /** 新しい順。並べる数より 1 つ多く引く (いちばん古い行の直前の版のため)。 */
  readonly revisions: readonly RevisionEntry[];
}

/** コレクションの進み具合 (#275 / ADR 0057)。主催だけが読む。 */
export interface CollectionProgress {
  readonly studio: Studio;
  readonly collection: StudioCollection;
  /** 出した人の login の順、同じ人の中では出した古い順。 */
  readonly entries: readonly ProgressEntry[];
  /** `PROGRESS_ENTRY_LIMIT` を超えたので、先頭の分だけを返した。 */
  readonly truncated: boolean;
}

/**
 * コレクションの進み具合を読む。主催でなければ null — 呼び出し側は 404 に倒す。
 *
 * 並べるのは `kind = 'entry'` の行 (メンバーが出した作品) だけ。ピックは主催自身が
 * 置くものなので並べない。削除した作品 (tombstone) も並べない。`sketchId` を渡すと、
 * その作品の行だけを返す (差分のページが、作品がこのコレクションに出されたものかを
 * 確かめるのに使う)。主催かは SQL の条件でも確かめる (`IS_HOST`)。
 */
export async function loadCollectionProgress(
  db: D1Database,
  studioId: string,
  collectionId: string,
  viewerId: number,
  options: {
    readonly sketchId?: string;
    /** 作品ごとに引く版の数。0 なら版を引かない。 */
    readonly revisionLimit: number;
  }
): Promise<CollectionProgress | null> {
  const head = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS} FROM studios st WHERE st.id = ? AND ${IS_HOST}`
    )
    .bind(studioId, studioId, viewerId)
    .first<StudioRow>();
  if (head === null) return null;

  const collectionRow = await db
    .prepare(
      `SELECT ${COLLECTION_COLUMNS} FROM studio_collections
        WHERE id = ? AND studio_id = ?`
    )
    .bind(collectionId, studioId)
    .first<CollectionRow>();
  if (collectionRow === null) return null;

  const sketchFilter =
    options.sketchId === undefined ? "" : "AND e.sketch_id = ?";
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url,
              e.collection_id AS entry_collection_id,
              e.added_by AS entry_added_by,
              e.added_at AS entry_added_at,
              e.added_revision AS entry_added_revision,
              e.kind AS entry_kind,
              e.exposed AS entry_exposed,
              e.hide_code AS entry_hide_code,
              adder.login AS entry_added_by_login,
              am.display_name AS entry_added_by_name,
              am.role = 'member' AS entry_added_by_member
         FROM studio_entries e
         JOIN sketches s ON s.id = e.sketch_id
         JOIN users u ON u.id = s.owner_id
         JOIN users adder ON adder.id = e.added_by
         LEFT JOIN studio_members am
           ON am.studio_id = ? AND am.user_id = e.added_by
        WHERE e.collection_id = ? AND e.kind = 'entry' AND s.deleted_at IS NULL
              ${sketchFilter}
        ORDER BY adder.login COLLATE NOCASE, e.added_at, e.sketch_id
        LIMIT ?`
    )
    .bind(
      studioId,
      collectionId,
      ...(options.sketchId === undefined ? [] : [options.sketchId]),
      PROGRESS_ENTRY_LIMIT + 1
    )
    .all<
      EntryRow & {
        entry_added_by_login: string;
        entry_added_by_name: string | null;
        entry_added_by_member: number | null;
      }
    >();

  const rows = results.slice(0, PROGRESS_ENTRY_LIMIT);
  // 作品ごとの版の一覧は 1 度の batch() で引く。Gist の無い作品は版も無い。
  const withGist =
    options.revisionLimit === 0
      ? []
      : rows.filter((row) => row.gist_id !== null);
  const revisionResults =
    withGist.length === 0
      ? []
      : await db.batch<{ revision: string; created_at: number }>(
          withGist.map((row) =>
            db
              .prepare(
                // 付け直された旧い版 (#1183) と、引っ込めた回の版 (#1499) は並べない。出した版だけは、
                // 提出の印を付ける行として残す。
                `SELECT revision, created_at FROM gist_revisions
                  WHERE gist_id = ?1
                    AND (revision = ?2
                         OR (${notReplacedSql("gist_revisions")}
                             AND ${notHiddenSql("?4", "gist_revisions.revision", "gist_revisions.created_at")}))
                  ORDER BY created_at DESC LIMIT ?3`
              )
              .bind(
                row.gist_id,
                row.entry_added_revision,
                options.revisionLimit,
                row.id
              )
          )
        );
  const revisionsByGist = new Map<string, RevisionEntry[]>(
    withGist.map((row, index) => [
      row.gist_id ?? "",
      (revisionResults[index]?.results ?? []).map((revision) => ({
        revision: revision.revision,
        createdAt: revision.created_at,
      })),
    ])
  );

  return {
    studio: toStudio(head),
    collection: toCollection(collectionRow),
    entries: rows.map((row) => ({
      entry: {
        collectionId: row.entry_collection_id,
        sketchId: row.id,
        addedBy: row.entry_added_by,
        addedAt: row.entry_added_at,
        addedRevision: row.entry_added_revision,
        kind: row.entry_kind as EntryKind,
        exposed: row.entry_exposed === 1,
        hideCode: row.entry_hide_code === 1,
      },
      sketch: toSketchWithOwner(row),
      addedByLogin: row.entry_added_by_login,
      addedByName: row.entry_added_by_name,
      addedByMember: row.entry_added_by_member === 1,
      revisions:
        row.gist_id === null ? [] : (revisionsByGist.get(row.gist_id) ?? []),
    })),
    truncated: results.length > PROGRESS_ENTRY_LIMIT,
  };
}

/**
 * コレクションに指定された雛形を確かめる (#276 / ADR 0060)。雛形にできなければ理由を返す。
 *
 * `keep` は今の雛形 (編集のとき)。同じ雛形を保つだけなら確かめ直さない — 雛形が後で
 * 凍結しても、ほかの項目 (締切など) を直せるようにする。
 */
export async function checkTemplate(
  db: D1Database,
  templateSketchId: string | null,
  keep: string | null
): Promise<TemplateRejection | null> {
  if (templateSketchId === null || templateSketchId === keep) return null;
  return templateRejection(await getSketch(db, templateSketchId));
}

/** コレクションの今の雛形。コレクションが無い・雛形が無ければ null。 */
export async function getCollectionTemplateId(
  db: D1Database,
  studioId: string,
  collectionId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT template_sketch_id FROM studio_collections
        WHERE id = ? AND studio_id = ?`
    )
    .bind(collectionId, studioId)
    .first<{ template_sketch_id: string | null }>();
  return row?.template_sketch_id ?? null;
}

/** 系譜の 1 行 (雛形から辿った派生 1 つ)。 */
export interface LineageEntry extends LineageItem {
  readonly sketch: SketchWithOwner;
  /** 雛形から数えた深さ (子が 1、孫が 2)。 */
  readonly depth: number;
  /** このコレクションに出した作品か (`kind = 'entry'`)。 */
  readonly submitted: boolean;
  /** 作者がこのスタジオで名乗った名前 (ADR 0082)。名乗っていなければ null。 */
  readonly ownerName: string | null;
}

/** コレクションの雛形からの系譜 (#276 / ADR 0060)。主催だけが読む。 */
export interface CollectionLineage {
  readonly studio: Studio;
  readonly collection: StudioCollection;
  /** 雛形。コレクションに雛形が無ければ null (派生も空)。 */
  readonly template: StudioPageTemplate | null;
  /** 浅い順、同じ深さでは派生した古い順。最大 `LINEAGE_LIMIT`。 */
  readonly entries: readonly LineageEntry[];
  /** `LINEAGE_LIMIT` を超えたので、先頭の分だけを返した。 */
  readonly truncated: boolean;
}

/**
 * 雛形からの派生を、スタジオの所属者の作品だけ辿って読む。主催でなければ null —
 * 呼び出し側は 404 に倒す。
 *
 * `forked_from_sketch_id` を再帰の CTE で辿る。深さは孫 (`LINEAGE_MAX_DEPTH`) まで。
 * **所属していない人の作品のところで辿るのを止める** (その下も並べない) — 限定公開の
 * 作品を所属の外へ出さず、知らない人の作品を経た系譜も持ち込まないため。削除した作品
 * (tombstone) も並べず、その下も辿らない。主催かは SQL の条件でも確かめる (`IS_HOST`)。
 */
export async function loadCollectionLineage(
  db: D1Database,
  studioId: string,
  collectionId: string,
  viewerId: number
): Promise<CollectionLineage | null> {
  const head = await db
    .prepare(
      `SELECT ${STUDIO_COLUMNS} FROM studios st WHERE st.id = ? AND ${IS_HOST}`
    )
    .bind(studioId, studioId, viewerId)
    .first<StudioRow>();
  if (head === null) return null;

  const collectionRow = await db
    .prepare(
      `SELECT ${COLLECTION_COLUMNS} FROM studio_collections
        WHERE id = ? AND studio_id = ?`
    )
    .bind(collectionId, studioId)
    .first<CollectionRow>();
  if (collectionRow === null) return null;

  const studio = toStudio(head);
  const collection = toCollection(collectionRow);
  const templateId = collection.templateSketchId;
  if (templateId === null) {
    return {
      studio,
      collection,
      template: null,
      entries: [],
      truncated: false,
    };
  }

  const [templateResult, treeResult] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                s.deleted_at AS template_deleted_at
           FROM sketches s
           JOIN users u ON u.id = s.owner_id
          WHERE s.id = ?`
      )
      .bind(templateId),
    db
      .prepare(
        `WITH RECURSIVE tree(id, depth) AS (
           SELECT s.id, 1
             FROM sketches s
             JOIN studio_members m ON m.studio_id = ? AND m.user_id = s.owner_id
            WHERE s.forked_from_sketch_id = ? AND s.deleted_at IS NULL
           UNION ALL
           SELECT s.id, t.depth + 1
             FROM tree t
             JOIN sketches s ON s.forked_from_sketch_id = t.id
             JOIN studio_members m ON m.studio_id = ? AND m.user_id = s.owner_id
            WHERE t.depth < ? AND s.deleted_at IS NULL
         )
         SELECT ${SKETCH_COLUMNS},
                u.login AS owner_login, u.avatar_url AS owner_avatar_url,
                t.depth AS lineage_depth,
                om.display_name AS lineage_owner_name,
                EXISTS (
                  SELECT 1 FROM studio_entries e
                   WHERE e.collection_id = ? AND e.sketch_id = s.id AND e.kind = 'entry'
                ) AS lineage_submitted
           FROM tree t
           JOIN sketches s ON s.id = t.id
           JOIN users u ON u.id = s.owner_id
           LEFT JOIN studio_members om
             ON om.studio_id = ? AND om.user_id = s.owner_id
          ORDER BY t.depth, s.created_at, s.id
          LIMIT ?`
      )
      .bind(
        studioId,
        templateId,
        studioId,
        LINEAGE_MAX_DEPTH,
        collectionId,
        studioId,
        LINEAGE_LIMIT + 1
      ),
  ]);

  const templateRow = (templateResult?.results ?? [])[0] as
    (SketchWithOwnerRow & { template_deleted_at: number | null }) | undefined;
  const template =
    templateRow === undefined
      ? null
      : (() => {
          const sketch = toSketchWithOwner(templateRow);
          return {
            sketch,
            deleted: templateRow.template_deleted_at !== null,
            frozen: sketch.gistDeletedAt !== null,
          };
        })();

  const rows = (treeResult?.results ?? []) as (SketchWithOwnerRow & {
    lineage_depth: number;
    lineage_submitted: number;
    lineage_owner_name: string | null;
  })[];
  return {
    studio,
    collection,
    template,
    entries: rows.slice(0, LINEAGE_LIMIT).map((row) => {
      const sketch = toSketchWithOwner(row);
      return {
        id: sketch.id,
        parentId: sketch.forkedFromSketchId ?? "",
        createdAt: sketch.createdAt,
        sketch,
        depth: row.lineage_depth,
        submitted: row.lineage_submitted === 1,
        ownerName: row.lineage_owner_name,
      };
    }),
    truncated: rows.length > LINEAGE_LIMIT,
  };
}

// --- Gist のまとめての取得 (#446 / ADR 0087) ------------------------------------

/**
 * スクリプトに入れる作品の条件。`e` = studio_entries、`s` = sketches。
 *
 * - メンバーが出した作品 (entry) で、出した時点で設定がオンだったもの (`e.gist_clone`)
 * - 出した人が作品の作者 (メンバーは自分の作品だけを出せる — 守りの重ね)
 * - 削除した作品 (ADR 0026) と、Gist が消えて凍結した作品は入れない (辿っても 404)
 */
const GIST_CLONE_SKETCH = `s.deleted_at IS NULL AND s.gist_deleted_at IS NULL AND s.gist_id IS NOT NULL`;

const GIST_CLONE_ENTRY = `e.kind = 'entry' AND e.gist_clone = 1
  AND e.added_by = s.owner_id
  AND ${GIST_CLONE_SKETCH}`;

/**
 * 出した版がまだ作者の Gist に届いていない (Gist へ後から送る作品の控えにある — #1014 /
 * #1015)。clone は Gist を取るので、届く前に取得するとその版は入らない。主催に知らせる。
 * Gist の外部編集との統合で付け直された版は、付け直した後の版が届いたかを見る (#1183)。
 */
const GIST_CLONE_PENDING = `EXISTS (SELECT 1 FROM gist_outbox o
   WHERE o.gist_id = s.gist_id
     AND o.revision = ${replacementSql("s.gist_id", "e.added_revision")})`;

export type GistCloneListing =
  | { readonly kind: "not_found" }
  | { readonly kind: "disabled" }
  | {
      readonly kind: "ok";
      readonly studioTitle: string;
      /** スタジオのコレクション全部を並び順に (番号を振るため)。 */
      readonly collections: readonly { id: string; title: string }[];
      readonly targets: readonly GistCloneTarget[];
    };

/**
 * まとめて取得する作品の一覧を引く。**Gist の ID を主催に渡す唯一の経路** (ADR 0065 の例外)。
 *
 * - 主催 (共同主催を含む) でなければ `not_found` (呼び出し側は 404 — 存在を漏らさない)
 * - 設定がオフなら `disabled`。Gist の ID は読みもしない
 *
 * 一覧を読む文にも主催であること・設定がオンであることを WHERE に重ねる。判定と読み出しの
 * 間に設定がオフにされても、ID を返さない。
 */
export async function listGistCloneTargets(
  db: D1Database,
  studioId: string,
  hostId: number,
  scope: GistScope
): Promise<GistCloneListing> {
  const head = await db
    .prepare(
      `SELECT st.title, st.gist_clone FROM studios st
        WHERE st.id = ? AND st.deleted_at IS NULL AND ${IS_HOST}`
    )
    .bind(studioId, studioId, hostId)
    .first<{ title: string; gist_clone: number }>();
  if (head === null) return { kind: "not_found" };
  if (head.gist_clone !== 1) return { kind: "disabled" };

  const [collections, targets] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT id, title FROM studio_collections
          WHERE studio_id = ?
          ORDER BY position, created_at, id`
      )
      .bind(studioId),
    db
      .prepare(
        `SELECT c.id AS collection_id, c.title AS collection_title, c.position,
                u.id AS user_id, u.login, s.id AS sketch_id, s.title AS sketch_title,
                s.gist_id, e.added_at, ${GIST_CLONE_PENDING} AS pending
           FROM studio_entries e
           JOIN studio_collections c ON c.id = e.collection_id
           JOIN studios st ON st.id = c.studio_id
           JOIN sketches s ON s.id = e.sketch_id
           JOIN users u ON u.id = s.owner_id
          WHERE c.studio_id = ? AND st.deleted_at IS NULL AND st.gist_clone = 1
            AND ${IS_HOST}
            AND ${GIST_CLONE_ENTRY}
            AND ${GIST_IN_SCOPE}
          ORDER BY c.position, u.login, e.added_at, s.id`
      )
      .bind(studioId, studioId, hostId, scope, scope),
  ]);

  const collectionRows = (collections?.results ?? []) as {
    id: string;
    title: string;
  }[];
  const targetRows = (targets?.results ?? []) as {
    collection_id: string;
    collection_title: string;
    position: number;
    user_id: number;
    login: string;
    sketch_id: string;
    sketch_title: string;
    gist_id: string;
    added_at: number;
    pending: number;
  }[];

  return {
    kind: "ok",
    studioTitle: head.title,
    collections: collectionRows.map((row) => ({
      id: row.id,
      title: row.title,
    })),
    targets: targetRows.map((row) => ({
      collectionId: row.collection_id,
      collectionTitle: row.collection_title,
      collectionPosition: row.position,
      userId: row.user_id,
      login: row.login,
      sketchId: row.sketch_id,
      sketchTitle: row.sketch_title,
      gistId: row.gist_id,
      addedAt: row.added_at,
      pending: row.pending === 1,
    })),
  };
}

/** 設定ページに出す件数。Gist の ID は読まない。 */
export interface GistCloneCounts {
  /** 取得の対象になる作品 (設定がオンの間に出された作品)。 */
  readonly included: number;
  /** メンバーが出したが、設定がオフの間に出されたので対象にならない作品。 */
  readonly excluded: number;
  /** 対象のうち、出した版がまだ作者の Gist に届いていない作品 (#1015)。 */
  readonly pending: number;
}

/**
 * 設定ページに出す件数を数える (設定がオンの間だけ呼ぶ)。件数だけで Gist の ID は返さない
 * ので、主催であることは呼び出し側 (設定ページ — `canManageStudio`) が確かめる。
 *
 * `excluded` は、取得できる作品 (削除・凍結していない) のうち、設定がオフの間に出された
 * もの (作者が出し直せば対象になる)。`pending` は対象のうち、出した版がまだ作者の Gist に
 * 届いていないもの (#1015)。
 */
export async function countGistCloneEntries(
  db: D1Database,
  studioId: string
): Promise<GistCloneCounts> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN ${GIST_CLONE_ENTRY} THEN 1 ELSE 0 END), 0) AS included,
         COALESCE(SUM(CASE WHEN e.gist_clone = 0 AND ${GIST_CLONE_SKETCH} THEN 1 ELSE 0 END), 0)
           AS excluded,
         COALESCE(SUM(CASE WHEN ${GIST_CLONE_ENTRY} AND ${GIST_CLONE_PENDING} THEN 1 ELSE 0 END), 0)
           AS pending
         FROM studio_entries e
         JOIN studio_collections c ON c.id = e.collection_id
         JOIN sketches s ON s.id = e.sketch_id
        WHERE c.studio_id = ? AND e.kind = 'entry'`
    )
    .bind(studioId)
    .first<{ included: number; excluded: number; pending: number }>();
  return {
    included: row?.included ?? 0,
    excluded: row?.excluded ?? 0,
    pending: row?.pending ?? 0,
  };
}

// --- スタジオの一覧・棚・検索 (#455 / ADR 0116) ------------------------------

interface ListedStudioRow {
  readonly id: string;
  readonly title: string;
  readonly created_at: number;
  readonly owner_login: string;
  readonly round_title: string | null;
  readonly round_deadline_at: number | null;
  readonly works: number;
}

/**
 * 一覧・棚・検索に共通の問い合わせ。`extra` は載るスタジオ (`st`) に足す条件、`args` は
 * その bind。規則は `listing.ts` の冒頭に書いたとおり。
 *
 * 受付中の回は窓関数でスタジオごとに締切の最も近い 1 つを選ぶ (同じ締切なら並び順)。
 * 作品数は非所属者に見える行 (`isEntryShown(null, …)` と同じ規則) を作品ごとに数える。
 */
async function queryListedStudios(
  db: D1Database,
  now: number,
  limit: number,
  extra: string,
  args: readonly (string | number)[]
): Promise<readonly ListedStudio[]> {
  const { results } = await db
    .prepare(
      `WITH listed AS (
         SELECT st.id, st.title, st.created_at, st.archived_at,
                u.login AS owner_login
           FROM studios st
           JOIN users u ON u.id = st.owner_id
          WHERE st.visibility = 'public'
            AND st.deleted_at IS NULL
            AND st.moderation_hold IS NULL
            ${extra}
       ),
       rounds AS (
         SELECT c.studio_id, c.title, c.deadline_at,
                ROW_NUMBER() OVER (
                  PARTITION BY c.studio_id
                  ORDER BY c.deadline_at, c.position, c.id
                ) AS nearest
           FROM studio_collections c
           JOIN listed l ON l.id = c.studio_id
          WHERE l.archived_at IS NULL
            AND c.draft = 0
            AND (c.opens_at IS NULL OR c.opens_at <= ?)
            AND c.deadline_at IS NOT NULL
            AND ? <= c.deadline_at
       )
       SELECT l.id, l.title, l.created_at, l.owner_login,
              r.title AS round_title, r.deadline_at AS round_deadline_at,
              (SELECT COUNT(DISTINCT e.sketch_id)
                 FROM studio_entries e
                 JOIN studio_collections ec ON ec.id = e.collection_id
                 JOIN sketches s ON s.id = e.sketch_id
                WHERE ec.studio_id = l.id
                  AND ec.draft = 0
                  AND s.deleted_at IS NULL
                  AND NOT (ec.hosts_only = 1 AND e.kind = 'entry')
                  AND (s.visibility = 'public' OR e.exposed = 1)) AS works
         FROM listed l
         LEFT JOIN rounds r ON r.studio_id = l.id AND r.nearest = 1
        ORDER BY r.deadline_at IS NULL, r.deadline_at, l.created_at DESC, l.id
        LIMIT ?`
    )
    .bind(...args, now, now, limit)
    .all<ListedStudioRow>();

  return results.map((row) => ({
    id: row.id,
    title: row.title,
    ownerLogin: row.owner_login,
    createdAt: row.created_at,
    openRound:
      row.round_title === null || row.round_deadline_at === null
        ? null
        : { title: row.round_title, deadlineAt: row.round_deadline_at },
    works: Number(row.works),
  }));
}

/** スタジオの一覧 (`/explore/studios`) とトップの棚の並び。 */
export function listPublicStudios(
  db: D1Database,
  now: number,
  limit: number
): Promise<readonly ListedStudio[]> {
  return queryListedStudios(db, now, limit, "", []);
}

/**
 * 検索語をすべて題か説明に含む公開のスタジオ (ADR 0116 の決定 4)。並びは一覧と同じ。
 * 語が無ければ何も引かない。
 */
export function searchPublicStudios(
  db: D1Database,
  terms: readonly string[],
  now: number,
  limit: number
): Promise<readonly ListedStudio[]> {
  if (terms.length === 0) return Promise.resolve([]);
  const extra = terms
    .map(
      () =>
        "AND (st.title LIKE ? ESCAPE '\\' OR st.description LIKE ? ESCAPE '\\')"
    )
    .join("\n            ");
  const args = terms.flatMap((term) => {
    const pattern = containsPattern(term);
    return [pattern, pattern];
  });
  return queryListedStudios(db, now, limit, extra, args);
}
