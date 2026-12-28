/**
 * 作品メタデータの読み書き (D1)。
 *
 * 所有者の確認はここで一緒にやる。「引いてから呼び出し側で持ち主を比べる」形にすると、
 * 比べ忘れた経路が 1 つでもあれば他人の作品を書き換えられてしまうため、
 * **更新系は必ず owner_id を条件に含める**。
 */

import type { GistScope } from "./gist-ref";
import {
  formatMotionRef,
  formatThumbnailLayout,
  parseMotionRef,
  parseThumbnailId,
  parseThumbnailLayout,
  type MotionRef,
  type ThumbnailLayout,
} from "@p5stage/shared";

import { isModerationHold } from "../moderation/report";

import type { DeletionSubject } from "./deletion";
import type { ContentVerdict, ListingHold } from "./fingerprint";
import {
  CREATION_COUNTS,
  CREATION_LIMITS,
  CreationLimitError,
} from "../limits/creation";
import { generateSketchId } from "./id";
import type { AiInvolvement } from "./ai-involvement";
import { SKETCH_LICENSE } from "./license";
import {
  LATEST_PER_AUTHOR_WINDOW,
  heldFromListing,
  LISTED_SKETCH,
  LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX,
  openPublicSketch,
  OWN_UNLISTED_SKETCH,
} from "./listed";
import { type Page, type PageCursor, toPage } from "./page-cursor";
import { replacementSql } from "./revision-aliases";
import { sealAssignments } from "./seal-sql";
import { THUMBNAIL_KEY_PREFIX } from "./thumbnail";
import { retirementDueAt } from "./thumbnail-retirement-plan";
import {
  isListingHold,
  type Sketch,
  type SketchInput,
  type SketchLineage,
  type SketchPatch,
  type SketchWithOwner,
  type Visibility,
} from "./sketch";

interface SketchRow {
  readonly id: string;
  readonly owner_id: number;
  readonly gist_id: string | null;
  readonly title: string;
  readonly description: string;
  readonly visibility: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly current_revision: string | null;
  readonly revision_etag: string | null;
  readonly revision_checked_at: number | null;
  readonly gist_deleted_at: number | null;
  readonly delivery_blocked_at: number | null;
  readonly delivery_blocked_revision: string | null;
  readonly forked_from_sketch_id: string | null;
  readonly forked_from_revision: string | null;
  readonly thumbnail_revision: string | null;
  readonly thumbnail_layout: string | null;
  readonly motion_thumbnail: string | null;
  readonly published_revision: string | null;
  readonly sealed_through: number | null;
  readonly published_thumbnail_revision: string | null;
  readonly published_thumbnail_layout: string | null;
  readonly published_motion_thumbnail: string | null;
  readonly gist_public: number | null;
  readonly like_count: number;
  readonly live_since: number | null;
  readonly studio_live_since: number | null;
  readonly studio_live_auto: number;
  readonly live_reactions: number;
  readonly ai_involvement: string | null;
  readonly remix_note: string;
  readonly listing_hold: string | null;
  readonly moderation_hold: string | null;
  readonly required_feature: string | null;
}

export interface SketchWithOwnerRow extends SketchRow {
  readonly owner_login: string;
  readonly owner_avatar_url: string | null;
}

const COLUMN_NAMES = [
  "id",
  "owner_id",
  "gist_id",
  "title",
  "description",
  "visibility",
  "created_at",
  "updated_at",
  "current_revision",
  "revision_etag",
  "revision_checked_at",
  "gist_deleted_at",
  "delivery_blocked_at",
  "delivery_blocked_revision",
  "forked_from_sketch_id",
  "forked_from_revision",
  "thumbnail_revision",
  "thumbnail_layout",
  "motion_thumbnail",
  "published_revision",
  "sealed_through",
  "published_thumbnail_revision",
  "published_thumbnail_layout",
  "published_motion_thumbnail",
  "gist_public",
  "like_count",
  "live_since",
  "studio_live_since",
  "studio_live_auto",
  "live_reactions",
  "ai_involvement",
  "remix_note",
  "listing_hold",
  "moderation_hold",
  "required_feature",
] as const;

const COLUMNS = COLUMN_NAMES.join(", ");

/** 結合したときに列名がぶつからないよう、表の別名を付けた並び。 */
export const SKETCH_COLUMNS = COLUMN_NAMES.map((name) => `s.${name}`).join(
  ", "
);

function toSketch(row: SketchRow): Sketch {
  return {
    id: row.id,
    ownerId: row.owner_id,
    gistId: row.gist_id,
    title: row.title,
    description: row.description,
    // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
    visibility: row.visibility as Visibility,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    currentRevision: row.current_revision,
    revisionEtag: row.revision_etag,
    revisionCheckedAt: row.revision_checked_at,
    gistDeletedAt: row.gist_deleted_at,
    deliveryBlockedAt: row.delivery_blocked_at,
    deliveryBlockedRevision: row.delivery_blocked_revision,
    forkedFromSketchId: row.forked_from_sketch_id,
    forkedFromRevision: row.forked_from_revision,
    thumbnailRevision: row.thumbnail_revision,
    // 読めない値は「測れていない」と同じに扱う (ホバー再生はカードの大きさで動かす)。
    thumbnailLayout: parseThumbnailLayout(row.thumbnail_layout),
    // 読めない値は「撮れていない」と同じに扱う (カードは静止画を出す)。
    motionThumbnail: parseMotionRef(row.motion_thumbnail),
    publishedRevision: row.published_revision,
    sealedThrough: row.sealed_through,
    publishedThumbnailRevision: row.published_thumbnail_revision,
    publishedThumbnailLayout: parseThumbnailLayout(
      row.published_thumbnail_layout
    ),
    publishedMotionThumbnail: parseMotionRef(row.published_motion_thumbnail),
    gistPublic: row.gist_public === null ? null : row.gist_public === 1,
    likeCount: row.like_count,
    liveSince: row.live_since,
    studioLiveSince: row.studio_live_since,
    studioLiveAuto: row.studio_live_auto === 1,
    liveReactions: row.live_reactions === 1,
    // CHECK 制約が値を縛っている (migrations/0035)。
    aiInvolvement: row.ai_involvement as AiInvolvement | null,
    remixNote: row.remix_note,
    // CHECK 制約が値を縛っている (migrations/0037)。知らない値は「載せてよい」と読む。
    listingHold: isListingHold(row.listing_hold) ? row.listing_hold : null,
    // CHECK 制約が値を縛っている (migrations/0038)。知らない値は「外していない」と読む。
    moderationHold: isModerationHold(row.moderation_hold)
      ? row.moderation_hold
      : null,
    requiredFeature: row.required_feature,
  };
}

/**
 * 作者と結合した行を作品に直す。`SKETCH_COLUMNS` と `u.login AS owner_login,
 * u.avatar_url AS owner_avatar_url` で引いた行が対象。スタジオに出された
 * 作品の一覧 (`lib/studios/store.ts`) も同じ形で作品を並べるので外へ出す。
 */
export function toSketchWithOwner(row: SketchWithOwnerRow): SketchWithOwner {
  return {
    ...toSketch(row),
    ownerLogin: row.owner_login,
    ownerAvatarUrl: row.owner_avatar_url,
  };
}

/**
 * 作品の器を作る。Gist はまだ紐付かない (2-3 で書き出す)。
 * 作品の数が上限に達していれば `CreationLimitError` を投げる。
 */
export async function createSketch(
  db: D1Database,
  ownerId: number,
  input: SketchInput,
  now: number,
  lineage: Omit<SketchLineage, "once"> | null = null
): Promise<Sketch> {
  const id = generateSketchId();

  const created = await db
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, description, visibility, created_at, updated_at,
          license, forked_from_sketch_id, forked_from_revision, forked_from_digest,
          required_feature)
       SELECT ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${CREATION_COUNTS.sketch} < ?`
    )
    .bind(
      id,
      ownerId,
      input.title,
      input.description,
      input.visibility,
      now,
      now,
      SKETCH_LICENSE,
      lineage?.sketchId ?? null,
      lineage?.revision ?? null,
      lineage?.digest ?? null,
      lineage?.requiredFeature ?? null,
      ownerId,
      CREATION_LIMITS.sketch
    )
    .run();
  if (!created.meta.changes) throw new CreationLimitError("sketch");

  return {
    id,
    ownerId,
    gistId: null,
    title: input.title,
    description: input.description,
    visibility: input.visibility,
    createdAt: now,
    updatedAt: now,
    currentRevision: null,
    revisionEtag: null,
    revisionCheckedAt: null,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId: lineage?.sketchId ?? null,
    forkedFromRevision: lineage?.revision ?? null,
    thumbnailRevision: null,
    thumbnailLayout: null,
    motionThumbnail: null,
    publishedRevision: null,
    sealedThrough: null,
    publishedThumbnailRevision: null,
    publishedThumbnailLayout: null,
    publishedMotionThumbnail: null,
    gistPublic: null,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature: lineage?.requiredFeature ?? null,
  };
}

/** 作者が、自分の作品の同じ版から作った作品 (消したものは数えない)。 */
const OWN_COPY = `SELECT id FROM sketches
  WHERE owner_id = ? AND forked_from_sketch_id = ? AND forked_from_revision = ?
    AND deleted_at IS NULL`;

/** 競合で止まった Gist の版 `revision` を、別の作品として保存してあればその ID (#1230)。 */
export async function findOwnCopy(
  db: D1Database,
  ownerId: number,
  sketchId: string,
  revision: string
): Promise<string | null> {
  const row = await db
    .prepare(`${OWN_COPY} ORDER BY created_at LIMIT 1`)
    .bind(ownerId, sketchId, revision)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/**
 * 既にある Gist を正本として作品を作る (派生 — Phase 4-3)。
 *
 * `createSketch` + `attachGist` の 2 手ではなく 1 文にする。間に挟まる隙が無くなるので、
 * **Gist の付いていない作品が失敗跡として残らない**。同じ Gist が別の作品に付いていれば
 * `gist_id` の UNIQUE 制約で落ちる。
 *
 * もとは外部の Gist の取り込み (Phase 2-6) のために作った。取り込みはやめた (ADR 0115) が、
 * 派生は GitHub 側に新しい Gist を作った後でここを通る。`lineage` を省けるのは取り込みの
 * 名残で、単体テストが系譜の無い作品を作るのに使う。
 *
 * `gistPublic` はその Gist が公開かという GitHub 側の事実 (`visibility` とは別 — #165)。
 *
 * `id` は派生が先に決めて渡す。派生は作品を作る前に Gist へ `LICENSE` を書き、そこに
 * 作品の URL (`/s/<id>`) が要る (#289 / ADR 0044 の決定 3)。
 */
export async function createSketchFromGist(
  db: D1Database,
  ownerId: number,
  input: SketchInput,
  gistId: string,
  gistPublic: boolean,
  now: number,
  lineage: SketchLineage | null = null,
  id: string = generateSketchId(),
  scope: GistScope = "local"
): Promise<Sketch> {
  const forkedFromSketchId = lineage?.sketchId ?? null;
  const forkedFromRevision = lineage?.revision ?? null;
  const forkedFromDigest = lineage?.digest ?? null;
  const requiredFeature = lineage?.requiredFeature ?? null;

  const created = await db
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, description, visibility, created_at, updated_at,
          forked_from_sketch_id, forked_from_revision, gist_public,
          license, forked_from_digest, gist_environment, required_feature)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${CREATION_COUNTS.sketch} < ?
          AND (? = 0 OR NOT EXISTS (${OWN_COPY}))`
    )
    .bind(
      id,
      ownerId,
      gistId,
      input.title,
      input.description,
      input.visibility,
      now,
      now,
      forkedFromSketchId,
      forkedFromRevision,
      gistPublic ? 1 : 0,
      SKETCH_LICENSE,
      forkedFromDigest,
      scope,
      requiredFeature,
      ownerId,
      CREATION_LIMITS.sketch,
      lineage?.once === true ? 1 : 0,
      ownerId,
      forkedFromSketchId,
      forkedFromRevision
    )
    .run();
  if (!created.meta.changes) throw new CreationLimitError("sketch");

  return {
    id,
    ownerId,
    gistId,
    title: input.title,
    description: input.description,
    visibility: input.visibility,
    createdAt: now,
    updatedAt: now,
    currentRevision: null,
    revisionEtag: null,
    revisionCheckedAt: null,
    gistDeletedAt: null,
    deliveryBlockedAt: null,
    deliveryBlockedRevision: null,
    forkedFromSketchId,
    forkedFromRevision,
    thumbnailRevision: null,
    thumbnailLayout: null,
    motionThumbnail: null,
    publishedRevision: null,
    sealedThrough: null,
    publishedThumbnailRevision: null,
    publishedThumbnailLayout: null,
    publishedMotionThumbnail: null,
    gistPublic,
    likeCount: 0,
    liveSince: null,
    studioLiveSince: null,
    studioLiveAuto: false,
    liveReactions: false,
    // 派生・取り込みでは引き継がない。書いた人が変われば関与も変わる (ADR 0071)。
    aiInvolvement: null,
    remixNote: "",
    listingHold: null,
    moderationHold: null,
    requiredFeature,
  };
}

export interface PublicSketchSummary {
  readonly login: string;
  readonly title: string;
  readonly description: string;
}

/** Markdown 用。作品 ID の索引で 1 件を引き、一覧に載る作品の概要だけを返す (#786)。 */
export function getPublicSketchSummary(
  db: D1Database,
  id: string
): Promise<PublicSketchSummary | null> {
  return db
    .prepare(
      `SELECT u.login, s.title, s.description
       FROM sketches s
       JOIN users u ON u.id = s.owner_id
      WHERE s.id = ? AND ${LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX}`
    )
    .bind(id)
    .first<PublicSketchSummary>();
}

/**
 * 作品を作者ごと引く。作品ページが要るのはこの形 (ログイン不要 — 要件 3.4)。
 *
 * 引く鍵は sketchId だけ。URL に載る login は表示のための飾りで、検索条件にしない
 * (`users.login` は改名で変わるため — ADR 0011)。
 */
export async function getSketchWithOwner(
  db: D1Database,
  id: string
): Promise<SketchWithOwner | null> {
  const row = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.id = ? AND s.deleted_at IS NULL`
    )
    .bind(id)
    .first<SketchWithOwnerRow>();

  if (row === null) return null;
  return {
    ...toSketch(row),
    ownerLogin: row.owner_login,
    ownerAvatarUrl: row.owner_avatar_url,
  };
}

/**
 * ID で引く。
 *
 * 公開範囲で絞らない。`unlisted` は「URL を知る人は見られる」という約束なので、
 * ID を知っていることが閲覧の条件そのものになる (要件 3.4)。
 *
 * **削除した作品 (tombstone — ADR 0026) は引かない。** 作品ページ・API・エディタはどれも
 * ここか `getSketchWithOwner` を通るので、tombstone を「無い」に揃える場所はこの 2 つだけ。
 */
export async function getSketch(
  db: D1Database,
  id: string
): Promise<Sketch | null> {
  const row = await db
    .prepare(
      `SELECT ${COLUMNS} FROM sketches WHERE id = ? AND deleted_at IS NULL`
    )
    .bind(id)
    .first<SketchRow>();

  return row === null ? null : toSketch(row);
}

/**
 * 持ち主として作品を引く。持ち主でなければ null (「無い」と区別しない — 他人の作品の
 * 存在を漏らさない)。作者だけの API (中身の読み書き・退避の ZIP) が使う。
 */
export async function getOwnedSketch(
  db: D1Database,
  id: string,
  ownerId: number
): Promise<Sketch | null> {
  const sketch = await getSketch(db, id);
  if (sketch === null || sketch.ownerId !== ownerId) return null;
  return sketch;
}

/**
 * 一覧の続きを引く条件 (UI 刷新 U-1)。前のページの最後の作品より古いものだけ。
 *
 * 並びは `updated_at DESC, id DESC` の全順序なので、条件も同じ 2 つの鍵で書く。
 * 一覧の 4 つの問い合わせ (新着・作者・タグ・検索) が同じ形で使う。
 */
function beforeClause(before: PageCursor | null): {
  readonly sql: string;
  readonly binds: readonly (number | string)[];
} {
  if (before === null) return { sql: "", binds: [] };
  return {
    sql: "AND (s.updated_at < ? OR (s.updated_at = ? AND s.id < ?))",
    binds: [before.updatedAt, before.updatedAt, before.id],
  };
}

/**
 * 公開作品を新しい順に、作者ごと引く (Phase 5 の新着ギャラリー。`/explore` の新着と
 * トップの新着の棚)。
 *
 * `visibility` を先頭に置いた `sketches_public` インデックス (0002) に乗る形。
 * **開けない作品と止まった作品は並べない** — 未保存 (`current_revision IS NULL`) は
 * 開いても中身が出ない。GitHub 側で消されて凍結した作品 (`gist_deleted_at`) は
 * 最後の版を見せ続けるが (ADR 0026)、もう更新されないので新着として探す対象にしない。
 *
 * **作者ごとに間引く** (`LATEST_PER_AUTHOR_WINDOW` — #449 / ADR 0068)。1 人の連投や
 * 続けての保存で新着が埋まらないよう、同じ作者は区切り 1 つにつき最新の 1 件だけ出す。
 * 間引いた作品も作者ページ・タグ・検索には出る。
 */
export async function listPublicSketches(
  db: D1Database,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<SketchWithOwner>> {
  const after = beforeClause(before);
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE ${LISTED_SKETCH}
          AND ${LATEST_PER_AUTHOR_WINDOW}
          ${after.sql}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(...after.binds, limit + 1)
    .all<SketchWithOwnerRow>();

  return toPage(
    results.map((row) => ({
      ...toSketch(row),
      ownerLogin: row.owner_login,
      ownerAvatarUrl: row.owner_avatar_url,
    })),
    limit
  );
}

/**
 * ある作者の公開作品を新しい順に (Phase 5 のユーザーページ)。
 *
 * 選定は `listPublicSketches` と同じで、絞りに作者が加わるだけ。`owner_id` を
 * 先頭に置いた `sketches_owner` インデックス (0002) に乗る。
 *
 * **本人が自分のページを見ていても限定公開は出さない。** 閲覧者ごとに中身の違う
 * HTML を作ると、共有キャッシュ (`s-maxage=60`) 越しに他人へ配られる。自分の作品の
 * 一覧はエディタ側が持っている (`listSketchesByOwner`)。
 */
export async function listPublicSketchesByOwner(
  db: D1Database,
  ownerId: number,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<SketchWithOwner>> {
  const after = beforeClause(before);
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.owner_id = ?
          AND ${LISTED_SKETCH}
          ${after.sql}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(ownerId, ...after.binds, limit + 1)
    .all<SketchWithOwnerRow>();

  return toPage(
    results.map((row) => ({
      ...toSketch(row),
      ownerLogin: row.owner_login,
      ownerAvatarUrl: row.owner_avatar_url,
    })),
    limit
  );
}

/**
 * 本人の限定公開の作品を新しい順に (#426)。並びとページ送りは `listPublicSketchesByOwner`
 * と同じで、条件だけが違う (`OWN_UNLISTED_SKETCH`)。
 *
 * **呼ぶのは本人だと確かめた後だけ。** 限定公開は URL の推測困難性だけが防御なので
 * (ADR 0011)、結果を他人や共有キャッシュへ渡さない (`/@<login>/unlisted` が線を引く)。
 */
export async function listUnlistedSketchesByOwner(
  db: D1Database,
  ownerId: number,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<SketchWithOwner>> {
  const after = beforeClause(before);
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.owner_id = ?
          AND ${OWN_UNLISTED_SKETCH}
          ${after.sql}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(ownerId, ...after.binds, limit + 1)
    .all<SketchWithOwnerRow>();

  return toPage(results.map(toSketchWithOwner), limit);
}

/**
 * ライブ中の公開作品の条件 (別名 `s` の `sketches` に対して)。`listLiveSketches` と
 * `listLiveSketchIds`、スタジオの所属者のライブ (`studios/store.ts` — #534) が共有する。
 */
export const LIVE_SKETCH_CONDITION = `s.live_since IS NOT NULL
          AND ${LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX}`;

/**
 * スタジオの所属者にだけ見せるライブ中の作品の条件 (#858 / ADR 0131。別名 `s`)。
 *
 * 作者が選んだ回なら限定公開、コレクションの「作業中を見せ合う」で自動で立った回 (#859) なら
 * 公開範囲を問わない (`presence.ts` の `isStudioLive` と同じ)。公開のライブが立っている作品は
 * 外さない側の UNION (`LIVE_SKETCH_CONDITION`) が拾うので、ここでは除く (棚に 2 度並ばない)。
 * ほかは書き出し済み・凍結していない・消していない・雛形のまま (ADR 0084) でない・
 * 運営が止めていない。公開の一覧には出ない作品を含むので、公開の条件 (`LISTED_SKETCH`) は使わない。
 * スタジオに結び付いているかは呼ぶ側が見る (`studios/live.ts` の `pickStudioLive`)。
 */
export const STUDIO_LIVE_SKETCH_CONDITION = `s.studio_live_since IS NOT NULL
          AND (+s.visibility = 'unlisted' OR s.studio_live_auto = 1)
          AND s.live_since IS NULL
          AND s.current_revision IS NOT NULL
          AND s.gist_deleted_at IS NULL
          AND s.deleted_at IS NULL
          AND s.listing_hold IS NULL
          AND s.moderation_hold IS NULL`;

/**
 * ライブ中の公開作品を、ライブが始まったのが新しい順に (#205 / ADR 0037。トップの棚)。
 *
 * 選定は `listPublicSketches` と同じ 3 条件 (公開・書き出し済み・凍結していない) に
 * `live_since IS NOT NULL` を足すだけ。フラグはライブにできる作品にしか立たないが、一覧の
 * 条件はフラグに頼らず並べる (立てる側と出す側の両方が線を引く — `showsLiveMark`)。
 *
 * **部分インデックス `sketches_live` (0021) に乗せる。** 索引に載っているのはライブ中の
 * 行だけで、並びもその索引の順なので、作品が何件あっても読むのはライブ中の数件。
 *
 * そのために `visibility` の比較に単項の `+` を付けて、**索引に使えない式にしてある**。
 * 素の `s.visibility = 'public'` だと、統計の無い SQLite は等号で引ける
 * `sketches_public` (visibility, updated_at) を選び、公開作品を全件読んでから一時表で
 * 並べ替える (`node:sqlite` の `EXPLAIN QUERY PLAN` で確かめた — `live-sketches.test.ts`)。
 * 意味は変わらない (`+` は値をそのまま返す)。
 */
export async function listLiveSketches(
  db: D1Database,
  limit: number
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE ${LIVE_SKETCH_CONDITION}
        ORDER BY s.live_since DESC
        LIMIT ?`
    )
    .bind(limit)
    .all<SketchWithOwnerRow>();

  return results.map(toSketchWithOwner);
}

/**
 * ライブ中の公開作品の ID だけを、`listLiveSketches` と同じ条件・同じ順で (#428)。
 *
 * 開いたままの一覧が「ライブ」の印を外すために引く (`/api/sketches/live`)。条件を
 * `listLiveSketches` と同じ断片 (`LIVE_SKETCH_CONDITION`) から作るので、棚に並ぶ作品と
 * ここで「まだライブ」と言う作品は食い違わない。読むのは `sketches_live` の索引だけ。
 */
export async function listLiveSketchIds(
  db: D1Database,
  limit: number
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id AS id
         FROM sketches s
        WHERE ${LIVE_SKETCH_CONDITION}
        ORDER BY s.live_since DESC
        LIMIT ?`
    )
    .bind(limit)
    .all<{ id: string }>();

  return results.map((row) => row.id);
}

/** 作者の作品を新しい順に。 */
export async function listSketchesByOwner(
  db: D1Database,
  ownerId: number,
  limit: number
): Promise<Sketch[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM sketches
        WHERE owner_id = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT ?`
    )
    .bind(ownerId, limit)
    .all<SketchRow>();

  return results.map(toSketch);
}

/**
 * メタデータを更新する。持ち主でなければ何も起きず false を返す。
 *
 * 「見つからない」と「持ち主ではない」を区別しない。区別して返すと、他人の作品の
 * 存在を ID から確かめられてしまう (unlisted の前提が崩れる)。
 */
export async function updateSketch(
  db: D1Database,
  id: string,
  ownerId: number,
  patch: SketchPatch,
  now: number
): Promise<Sketch | null> {
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];

  if (patch.title !== undefined) {
    assignments.push("title = ?");
    values.push(patch.title);
  }
  if (patch.description !== undefined) {
    assignments.push("description = ?");
    values.push(patch.description);
  }
  if (patch.visibility !== undefined) {
    assignments.push("visibility = ?");
    values.push(patch.visibility);
    // ライブのフラグは公開作品だけのもの (ADR 0037)。**限定公開へ変える同じ文で下ろす** —
    // 下ろすのを Durable Object の次の起床に任せると、その間「限定公開なのにライブ中」の
    // 行が残る。公開へ戻したときに立て直すのは、繋ぎ直した作者の接続。
    if (patch.visibility !== "public") assignments.push("live_since = NULL");
    // スタジオに見せるライブ (ADR 0131) は、**公開範囲をどちらへ変えても下ろす**。限定公開で
    // 所属者にだけ見せていた回が、公開へ変えた途端に外へのライブへ変わらないように。
    // 作者の選択は Durable Object が公開範囲の変化を見て取り消す (`channel.ts`)。
    assignments.push("studio_live_since = NULL", "studio_live_auto = 0");
  }
  // 中身への手入れかどうか。AI の関与の申告と「何を変えたか」だけなら `updated_at` を進めない —
  // 一覧の並びは「最後に中身へ手を入れた順」で、申告を選び直しただけで順番を動かさない
  // (ライセンスと同じ — migrations/0035)。
  const touchesContent = assignments.length > 0;
  if (patch.aiInvolvement !== undefined) {
    assignments.push("ai_involvement = ?");
    values.push(patch.aiInvolvement);
  }
  if (patch.remixNote !== undefined) {
    assignments.push("remix_note = ?");
    values.push(patch.remixNote);
  }
  if (assignments.length === 0) return null;

  if (touchesContent) {
    assignments.push("updated_at = ?");
    values.push(now);
  }

  const result = await db
    .prepare(
      `UPDATE sketches SET ${assignments.join(", ")}
        WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`
    )
    .bind(...values, id, ownerId)
    .run();

  // 0 行なら「無い」か「他人のもの」。どちらも呼び出し側の扱いは同じ。
  if (result.meta.changes === 0) return null;
  return getSketch(db, id);
}

/** `LICENSE` に書く、系譜の 1 世代の事実。 */
export interface LicenseLineageNode {
  readonly id: string;
  readonly ownerLogin: string;
  readonly visibility: Visibility;
  /** 削除した作品 (tombstone — ADR 0026) なら非 null。 */
  readonly deletedAt: number | null;
  /** 派生した時点の中身の指紋 (ADR 0084)。派生でない・分からなければ null。 */
  readonly forkedFromDigest: string | null;
}

/**
 * 系譜を辿る深さの上限。派生は新しい作品にしか派生元を書かないので循環は起きないが、
 * 行が壊れていても問い合わせが終わるようにしておく。実際の系譜が届く深さではない。
 */
const LICENSE_LINEAGE_LIMIT = 1000;

/**
 * 作品と、その派生元を先祖まで引く (#289 / #709)。先頭が `id` の作品で、後ろほど上流。
 * 作品が無ければ空。**削除した作品 (tombstone) も引く。**
 *
 * 上流が消えても、子が受け取った許しと元の作者のクレジットは消えない。`getSketch` は
 * tombstone を「無い」と答えるので、`LICENSE` に元の作者を書くには足りない。tombstone は
 * 派生元の列を持ち続ける (`deleteSketch`) ので、消えた作品の先まで辿れる。
 */
export async function getLicenseLineage(
  db: D1Database,
  id: string
): Promise<LicenseLineageNode[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE lineage (id, depth) AS (
         SELECT ?1, 0
         UNION ALL
         SELECT s.forked_from_sketch_id, l.depth + 1
           FROM lineage l
           JOIN sketches s ON s.id = l.id
          WHERE s.forked_from_sketch_id IS NOT NULL AND l.depth < ?2
       )
       SELECT s.id, u.login AS owner_login, s.visibility, s.deleted_at,
              s.forked_from_digest
         FROM lineage l
         JOIN sketches s ON s.id = l.id
         JOIN users u ON u.id = s.owner_id
        ORDER BY l.depth`
    )
    .bind(id, LICENSE_LINEAGE_LIMIT)
    .all<{
      id: string;
      owner_login: string;
      visibility: string;
      deleted_at: number | null;
      forked_from_digest: string | null;
    }>();
  return results.map((row) => ({
    id: row.id,
    ownerLogin: row.owner_login,
    visibility: row.visibility as Visibility,
    deletedAt: row.deleted_at,
    forkedFromDigest: row.forked_from_digest,
  }));
}

/**
 * 更新時刻だけを進める。Gist へ書き出したときに使う。
 *
 * メタデータは変わらないが、一覧の並び (updated_at DESC) は「最後に手を入れた順」で
 * ないと役に立たない。持ち主でなければ何も起きない。
 */
export async function touchSketch(
  db: D1Database,
  id: string,
  ownerId: number,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare("UPDATE sketches SET updated_at = ? WHERE id = ? AND owner_id = ?")
    .bind(now, id, ownerId)
    .run();

  return result.meta.changes > 0;
}

/**
 * Gist を紐付ける。
 *
 * 既に紐付いている作品は上書きしない。**作品と Gist は生涯 1 対 1** で、付け替える
 * 道は無い (切り離しは ADR 0026 で廃止した。Gist が消えた作品は凍結する)。
 * 「まだ無いときだけ書く」ので、**別タブが先に紐付けていたときに気付ける**ように
 * もなっている (false が返る)。
 *
 * 紐付く Gist は保存のエンドポイントが作ったもので、常に secret (`gist_public = 0` — #165)。
 */
export async function attachGist(
  db: D1Database,
  id: string,
  ownerId: number,
  gistId: string,
  now: number,
  scope: GistScope
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sketches SET gist_id = ?, gist_public = 0, gist_environment = ?, updated_at = ?
        WHERE id = ? AND owner_id = ? AND gist_id IS NULL AND deleted_at IS NULL`
    )
    .bind(gistId, scope, now, id, ownerId)
    .run();

  return result.meta.changes > 0;
}

/**
 * 配信するリビジョンを進める (ADR 0011)。
 *
 * 所有者で絞らない。**これは持ち主が決める値ではなく、GitHub にある事実のコピー**で、
 * 保存経路だけでなく閲覧時の再検証からも書かれる (そこにログイン中の人はいない)。
 * 書き換えの入口は id を自分で引き当てた経路に限られる。
 *
 * **凍結した作品 (tombstone) では進めない** (ADR 0026)。消えたと確定した作品は
 * 最後の版で止まり、戻らない。確定は 404 を 2 回見てから (`confirmGistGone`) なので、
 * 一時的な 404 で凍ることはない。以前はここで tombstone を外していたが、凍結を
 * 取り消せない判断にしたので、版が進む経路からも外さない。
 *
 * **tombstone (削除した作品) でも進めない** (ADR 0060)。保存は作品を確かめてから Gist に
 * 書くので、その間に削除が着地しうる。版が進むと tombstone が配れる版を持ってしまう。
 *
 * **一覧に載せない理由 (`listing_hold`) も同じ文で書き直す** (#450 / ADR 0084)。中身が
 * 既定のテンプレートのままなら `template`、派生した時点の指紋 (`forked_from_digest`) と
 * 同じなら `unchanged_fork`、どちらでもなければ NULL。版と判定を 1 文で動かすので、
 * 「版は進んだが判定は古い版のまま」が残らない。
 *
 * ここで書くのは作者の最新の判定で、一覧が見る作品の顔の判定 (`published_listing_hold`) は
 * 区切りが写す (#704)。**書く版が既に顔なら、顔の判定も一緒に書く** — 閲覧時の埋め合わせは
 * 同じ版を書き直すので、区切りが空振りして顔に届かない。
 *
 * **進めたら true、条件 (`order` — #778) で空振りしたら false。** 空振りは、もっと新しい版が
 * 先に配信へ載っていたということ。呼び出し側は知らせを出さない。
 */
export async function setCurrentRevision(
  db: D1Database,
  id: string,
  revision: string,
  etag: string | null,
  now: number,
  content: ContentVerdict,
  order: RevisionOrder = {}
): Promise<boolean> {
  // 控えに積んでから配信の版を進めるまでの間に、外部編集の上へ付け直されていれば新しい ID で
  // 書く (#1183)。旧い ID のまま書くと、もう控えにも Gist にも無い版が作者の最新になる。
  const target = replacementSql("sketches.gist_id", "?1");
  const verdict = `CASE
                WHEN ?4 THEN 'template'
                WHEN forked_from_digest = ?5 THEN 'unchanged_fork'
                ELSE NULL
              END`;
  const face = order.seal
    ? sealAssignments(target, verdict)
    : `published_listing_hold = CASE WHEN published_revision = ${target}
                THEN ${verdict} ELSE published_listing_hold END`;
  const committedAt = order.committedAt ?? null;
  const result = await db
    .prepare(
      `UPDATE sketches
          SET current_revision = ${target}, revision_etag = ?2, revision_checked_at = ?3,
              revision_committed_at = COALESCE(?7, revision_committed_at),
              listing_hold = ${verdict},
              ${face}
        WHERE id = ?6 AND gist_deleted_at IS NULL AND deleted_at IS NULL
          AND (?7 IS NULL OR revision_committed_at IS NULL
               OR revision_committed_at <= ?7)
          AND (?8 = 0 OR current_revision IS ?9)`
    )
    .bind(
      revision,
      etag,
      now,
      content.template ? 1 : 0,
      content.fingerprint,
      id,
      committedAt,
      order.expected === undefined ? 0 : 1,
      order.expected ?? null
    )
    .run();
  return result.meta.changes > 0;
}

/**
 * 配信の版を進める条件と、進めるときに一緒に書くもの (#778)。
 *
 * 配信処理は R2 へ書いてから版を進めるので、**完了順は始めた順と限らない**。古い版の処理が
 * 後から終わっても配信の版を新→旧へ戻さないよう、どの経路も次のどちらかで守る。
 * 「一律に最初の更新だけを採る」形にしないのは、古い処理の方が先に終わることもあるため。
 */
export interface RevisionOrder {
  /**
   * その版が Gist でできた時刻 (ミリ秒)。今の配信の版より古い世代なら進めない。
   * 同じ時刻 (GitHub の時刻は秒まで) は進める — 万一古い方が残っても、保存は ETag を
   * 持たないので、次の再検証が条件付きにならずに今の Gist を取り直して直す。
   * null は分からない (比べない)。
   */
  readonly committedAt?: number | null;
  /**
   * 読み始めた時点の配信の版 (再検証・閲覧時の埋め合わせ)。今の版がこれと違えば
   * (その間に別の処理が進めた) 進めない。`undefined` は比べない (保存)。
   */
  readonly expected?: string | null;
  /**
   * 同じ文で編集の回を区切り、進めた版を作品の顔にする (#679)。進める版の確認と顔の
   * 書き換えを 1 文にまとめるので、間に割り込んだ別の版 (編集の回の途中の保存) を
   * 顔にしない。
   */
  readonly seal?: boolean;
}

/**
 * 作品の今の「一覧に載せない理由」(#551)。作品が無ければ null。
 *
 * 保存の応答に添える。判定は版が進むとき (`setCurrentRevision`) に書かれるので、保存の
 * 前に読んだ行の値は古い。保存で進めた後に、この列だけを読み直す。
 */
export async function getListingHold(
  db: D1Database,
  id: string
): Promise<ListingHold | null> {
  const row = await db
    .prepare("SELECT listing_hold FROM sketches WHERE id = ?")
    .bind(id)
    .first<{ listing_hold: string | null }>();
  return isListingHold(row?.listing_hold) ? row.listing_hold : null;
}

/** 一覧に載せない理由の埋め戻し (#552) で、1 件を判定し直すのに要る事実。 */
export interface ListingHoldBackfillTarget {
  readonly id: string;
  readonly gistId: string;
  readonly currentRevision: string;
  /** 派生した時点の子の指紋。この列より前に作った派生は null。 */
  readonly forkedFromDigest: string | null;
  /** 派生元の Gist と、派生した時点の親の版 (派生でなければ null)。 */
  readonly parentGistId: string | null;
  readonly forkedFromRevision: string | null;
}

/**
 * 埋め戻しの対象を、ID の順に `after` の次から `limit` 件引く (#552)。
 *
 * 配信している版があり、凍結も削除もしていない作品だけ (`setCurrentRevision` が書く
 * 作品と同じ範囲)。派生なら親の Gist も引く — 親が削除済み (tombstone) でも行と
 * `gist_id` は残るので引ける。
 */
export async function listListingHoldBackfillTargets(
  db: D1Database,
  after: string | null,
  limit: number
): Promise<ListingHoldBackfillTarget[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.gist_id, s.current_revision, s.forked_from_digest,
              s.forked_from_revision, p.gist_id AS parent_gist_id
         FROM sketches s
         LEFT JOIN sketches p ON p.id = s.forked_from_sketch_id
        WHERE s.id > ?
          AND s.gist_id IS NOT NULL
          AND s.current_revision IS NOT NULL
          AND s.gist_deleted_at IS NULL
          AND s.deleted_at IS NULL
        ORDER BY s.id
        LIMIT ?`
    )
    .bind(after ?? "", limit)
    .all<{
      id: string;
      gist_id: string;
      current_revision: string;
      forked_from_digest: string | null;
      forked_from_revision: string | null;
      parent_gist_id: string | null;
    }>();
  return results.map((row) => ({
    id: row.id,
    gistId: row.gist_id,
    currentRevision: row.current_revision,
    forkedFromDigest: row.forked_from_digest,
    parentGistId: row.parent_gist_id,
    forkedFromRevision: row.forked_from_revision,
  }));
}

/** 一覧に載る作品と、公開なのに一覧から外れている作品の数 (#552 の記録)。 */
export interface ListingCounts {
  readonly listed: number;
  readonly publicHeld: number;
}

/**
 * 一覧に載る作品の数と、公開なのに中身が雛形・派生元のままで外れている作品の数。
 * 埋め戻しを見終えたときにログへ残し、流す前後で一覧がどれだけ減ったかを辿れるようにする。
 */
export async function countListing(db: D1Database): Promise<ListingCounts> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM sketches s WHERE ${LISTED_SKETCH}) AS listed,
         (SELECT COUNT(*) FROM sketches s
           WHERE s.visibility = 'public'
             AND ${heldFromListing("s")} IS NOT NULL
             AND s.deleted_at IS NULL) AS public_held`
    )
    .first<{ listed: number; public_held: number }>();
  return { listed: row?.listed ?? 0, publicHeld: row?.public_held ?? 0 };
}

/**
 * 既存の作品の判定を書き直す (#552)。書けたら true。
 *
 * 判定の式は `setCurrentRevision` と同じ (雛形を優先し、派生した時点の指紋と同じなら
 * `unchanged_fork`)。`forkDigest` は派生した時点の親の版から求めた指紋で、
 * `forked_from_digest` が空のときだけ刻む (派生のときに刻んだ値を上書きしない)。
 *
 * **読んだ版がまだ配信中のときだけ書く** (`current_revision = ?`)。R2 を読んでいる間に
 * 保存が着地していれば、そちらが新しい版で判定を書き終えている。読んだ版が作品の顔でも
 * あるなら、一覧が見る顔の判定も一緒に書く (`setCurrentRevision` と同じ — #704)。
 */
export async function backfillListingHold(
  db: D1Database,
  id: string,
  revision: string,
  content: ContentVerdict,
  forkDigest: string | null
): Promise<boolean> {
  // SET の右辺は更新前の行を読む。刻む指紋と比べる指紋は同じ COALESCE で揃える。
  const verdict = `CASE
                WHEN ?2 THEN 'template'
                WHEN COALESCE(forked_from_digest, ?1) = ?3 THEN 'unchanged_fork'
                ELSE NULL
              END`;
  const result = await db
    .prepare(
      `UPDATE sketches
          SET forked_from_digest = COALESCE(forked_from_digest, ?1),
              listing_hold = ${verdict},
              published_listing_hold = CASE WHEN published_revision = ?5
                THEN ${verdict} ELSE published_listing_hold END
        WHERE id = ?4 AND current_revision = ?5
          AND gist_deleted_at IS NULL AND deleted_at IS NULL`
    )
    .bind(
      forkDigest,
      content.template ? 1 : 0,
      content.fingerprint,
      id,
      revision
    )
    .run();
  return result.meta.changes > 0;
}

/** サムネイルを記すときの選び方 (#891 / ADR 0134)。 */
export interface ThumbnailWriteOptions {
  /**
   * 外れた 1 枚を消してよくなる時刻 (`thumbnail_retirements.due_at`)。既定は今から
   * 猶予 (30 日) の後 (`retirementDueAt`)。
   */
  readonly retireAt?: number;
  /**
   * 今の 1 枚がまだ無いときだけ書く。保存の着地で自動で撮った最初の 1 枚に使う —
   * 確かめてから書くまでの間に作者が登録した 1 枚を、自動の 1 枚で上書きしない。
   */
  readonly onlyIfEmpty?: boolean;
}

/** 識別子の版の部分。読めなければ投げる (呼び出し側はサーバーが作った識別子だけを渡す)。 */
function revisionOfThumbnail(thumbnailId: string): string {
  const parsed = parseThumbnailId(thumbnailId);
  if (parsed === null) {
    throw new Error(`サムネイルの識別子を読めません: ${thumbnailId}`);
  }
  return parsed.revision;
}

/**
 * サムネイルを記す (Phase 4-4 / ADR 0019、登録式は ADR 0134)。列には識別子
 * (`<revision>~<撮影の印>`) を入れ、照合は版の部分で行う。
 *
 * 所有者で絞る。**これは持ち主の操作の結果**で、書けるのは自分の作品のサムネイルを
 * 上げた本人だけ (`setCurrentRevision` が絞らないのは、あちらが GitHub にある
 * 事実のコピーで閲覧経路からも書かれるため)。
 *
 * **まだその版が配信中のときだけ書く** (`current_revision = ?`、#215)。受け取りの
 * エンドポイントは版を確かめてから R2 → D1 の順に書くので、その間に別のタブが保存して
 * 版を進め、新しい版のサムネイルまで記し終えていることがある。条件が無いと、後から
 * 着地した古い版が作品の顔を巻き戻す。
 *
 * **凍結 (ADR 0026) した作品にも書かない** (`gist_deleted_at IS NULL`、#248)。
 * 受け取りのエンドポイントは凍結を事前に確かめるが、確かめてから書くまでの間に凍結が
 * 着地しうる。凍結は `current_revision` を動かさないので、版の条件だけでは止まらない。
 *
 * **外れた 1 枚を差し替えと同じ batch で予定表に積む** (`thumbnail_retirements` — #800 /
 * ADR 0134)。積むのは書けたときだけ (同じ条件の `INSERT … SELECT` を先に流す) で、前の
 * 1 枚が無ければ積まない。顔の 1 枚 (`published_thumbnail_revision`) も一緒に進むなら、
 * 外れた顔の 1 枚も積む (ふつうは前の今の 1 枚と同じで、二度は積まない)。消すかどうかは
 * Cron が消す直前に照合して決めるので、ここでは使われているかを見ない。
 *
 * 書けなければ false — 持ち主でないか、版が進んでいたか、凍結された (`onlyIfEmpty` なら
 * 既に今の 1 枚があった)。
 *
 * `updated_at` は動かさない。一覧の並びは「最後に手を入れた順」であってほしく、
 * サムネイルの差し替えで順番が動くと、中身が変わっていない作品が上がってくる。
 *
 * その版が既に作品の顔 (`published_revision` — #679 / ADR 0108) なら、顔の 1 枚も
 * 同じ文で進める。区切りの後にサムネイルが着地した (撮影が区切りに追いつかなかった)
 * 場合で、進めないと顔の 1 枚が前の版のまま残る。顔でなければ顔の 1 枚は動かさない —
 * 編集の回の途中の版のサムネイルを作者以外に見せない (区切りが写す)。
 */
export async function setThumbnailRevision(
  db: D1Database,
  id: string,
  ownerId: number,
  thumbnailId: string,
  layout: ThumbnailLayout | null = null,
  options: ThumbnailWriteOptions = {}
): Promise<boolean> {
  const revision = revisionOfThumbnail(thumbnailId);
  const retireAt = options.retireAt ?? retirementDueAt(Date.now());
  const target = `id = ?1 AND owner_id = ?2 AND current_revision = ?3
          AND gist_deleted_at IS NULL${
            options.onlyIfEmpty === true
              ? " AND thumbnail_revision IS NULL"
              : ""
          }`;
  const key = (column: string) => `?4 || id || '/' || ${column} || '.png'`;
  const results = await db.batch([
    // 外れる今の 1 枚。
    db
      .prepare(
        `INSERT OR IGNORE INTO thumbnail_retirements (key, sketch_id, due_at)
         SELECT ${key("thumbnail_revision")}, id, ?5 FROM sketches
          WHERE ${target} AND thumbnail_revision IS NOT NULL`
      )
      .bind(id, ownerId, revision, THUMBNAIL_KEY_PREFIX, retireAt),
    // 一緒に進む顔の 1 枚が、今の 1 枚と違っていたら、それも外れる。
    db
      .prepare(
        `INSERT OR IGNORE INTO thumbnail_retirements (key, sketch_id, due_at)
         SELECT ${key("published_thumbnail_revision")}, id, ?5 FROM sketches
          WHERE ${target} AND published_revision = ?3
            AND published_thumbnail_revision IS NOT NULL
            AND published_thumbnail_revision IS NOT thumbnail_revision`
      )
      .bind(id, ownerId, revision, THUMBNAIL_KEY_PREFIX, retireAt),
    // 見え方 (ADR 0040) はその 1 枚のものなので、識別子と同じ文で書く。測れて
    // いなければ NULL で上書きする — 前の 1 枚の見え方を新しいサムネイルに当てない。
    db
      .prepare(
        `UPDATE sketches SET thumbnail_revision = ?4, thumbnail_layout = ?5,
              published_thumbnail_revision = CASE WHEN published_revision = ?3
                THEN ?4 ELSE published_thumbnail_revision END,
              published_thumbnail_layout = CASE WHEN published_revision = ?3
                THEN ?5 ELSE published_thumbnail_layout END
        WHERE ${target}`
      )
      .bind(
        id,
        ownerId,
        revision,
        thumbnailId,
        layout === null ? null : formatThumbnailLayout(layout)
      ),
  ]);

  return (results[results.length - 1]?.meta.changes ?? 0) > 0;
}

/**
 * 動くサムネイル (#268 / ADR 0042) を記す。列には `<識別子>.<拡張子>` を入れ、照合は
 * 識別子の版の部分で行う (ADR 0134)。
 *
 * 条件は静止画 (`setThumbnailRevision`) と同じ — 持ち主だけ・**その版がまだ配信中の
 * ときだけ** (#215)・凍結していない作品だけ (#248)。外れた 1 本を同じ batch で予定表に
 * 積むのも同じ。作者が撮影モードで撮った動きは公開範囲を問わずに書く (ADR 0134)。
 * `onlyIfEmpty` (保存の着地で自動で撮った最初の 1 本) は公開作品だけに書く: 受け取りの
 * エンドポイントが確かめた後に限定公開へ変えられていたら、一覧に出ない作品のために
 * 自動の動画を指さない。
 *
 * 書けなければ false。`updated_at` は動かさない (静止画と同じ理由)。顔の 1 枚 (#679) も
 * 静止画と同じく、その版が既に顔のときだけ一緒に進める。
 */
export async function setMotionThumbnail(
  db: D1Database,
  id: string,
  ownerId: number,
  ref: MotionRef,
  options: ThumbnailWriteOptions = {}
): Promise<boolean> {
  const revision = revisionOfThumbnail(ref.revision);
  const retireAt = options.retireAt ?? retirementDueAt(Date.now());
  const target = `id = ?1 AND owner_id = ?2 AND current_revision = ?3
          AND gist_deleted_at IS NULL${
            options.onlyIfEmpty === true
              ? " AND motion_thumbnail IS NULL AND visibility = 'public'"
              : ""
          }`;
  const key = (column: string) => `?4 || id || '/' || ${column}`;
  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO thumbnail_retirements (key, sketch_id, due_at)
         SELECT ${key("motion_thumbnail")}, id, ?5 FROM sketches
          WHERE ${target} AND motion_thumbnail IS NOT NULL`
      )
      .bind(id, ownerId, revision, THUMBNAIL_KEY_PREFIX, retireAt),
    db
      .prepare(
        `INSERT OR IGNORE INTO thumbnail_retirements (key, sketch_id, due_at)
         SELECT ${key("published_motion_thumbnail")}, id, ?5 FROM sketches
          WHERE ${target} AND published_revision = ?3
            AND published_motion_thumbnail IS NOT NULL
            AND published_motion_thumbnail IS NOT motion_thumbnail`
      )
      .bind(id, ownerId, revision, THUMBNAIL_KEY_PREFIX, retireAt),
    db
      .prepare(
        `UPDATE sketches SET motion_thumbnail = ?4,
              published_motion_thumbnail = CASE WHEN published_revision = ?3
                THEN ?4 ELSE published_motion_thumbnail END
        WHERE ${target}`
      )
      .bind(id, ownerId, revision, formatMotionRef(ref)),
  ]);

  return (results[results.length - 1]?.meta.changes ?? 0) > 0;
}

/**
 * 置いた 1 枚を、どこからも指されないまま予定表に積む (#800 / ADR 0134)。
 *
 * 受け取りのエンドポイントが R2 に置いた後、台帳に書けなかった (版が進んでいた・凍結された・
 * 自動の 1 枚の前に作者が登録していた) ときに使う。受け取りの経路では消さない決まり
 * (ADR 0036) を保ち、猶予の後に Cron が消す。同じキーが既に積まれていれば何もしない。
 */
export async function retireThumbnailKey(
  db: D1Database,
  key: string,
  sketchId: string,
  retireAt: number
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO thumbnail_retirements (key, sketch_id, due_at)
       VALUES (?, ?, ?)`
    )
    .bind(key, sketchId, retireAt)
    .run();
}

/** 突き合わせたが変わっていなかった。次に確かめるまでの時計を進めるだけ。 */
export async function markRevisionChecked(
  db: D1Database,
  id: string,
  now: number
): Promise<void> {
  await db
    .prepare("UPDATE sketches SET revision_checked_at = ? WHERE id = ?")
    .bind(now, id)
    .run();
}

/**
 * 配信が断った版のフラグを立てる (#70)。
 *
 * `revision_checked_at` も一緒に進める。**断りは「変わっていなかった」とは違う**が、
 * 次に確かめるまでの間隔は同じでよく、進めないと閲覧のたびに GitHub を叩き続ける。
 * `revision_etag` は書かない — 書くと次の再検証が 304 で返り、作者が GitHub 側を
 * 直しても永久に気付かない。
 *
 * 既にフラグが立っていても上書きする。`markGistDeleted` (最初に気付いた時点が正しい)
 * とは逆で、**断った版は編集のたびに変わる**ので、作者に見せるのは最後に断った版。
 */
export async function markDeliveryBlocked(
  db: D1Database,
  id: string,
  revision: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches
          SET delivery_blocked_at = ?, delivery_blocked_revision = ?,
              revision_checked_at = ?
        WHERE id = ?`
    )
    .bind(now, revision, now, id)
    .run();
}

/**
 * 断りのフラグを消す (#70)。
 *
 * 呼ぶのは配信が進んだとき 1 か所 (`publishRevision`) だけ。作者が保存で直しても、
 * GitHub 側を直して再検証が通っても、**版が進んだ**という同じ事実で解ける。
 */
export async function clearDeliveryBlock(
  db: D1Database,
  id: string
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches
          SET delivery_blocked_at = NULL, delivery_blocked_revision = NULL
        WHERE id = ? AND delivery_blocked_at IS NOT NULL`
    )
    .bind(id)
    .run();
}

/**
 * Gist が GitHub 側で消えたフラグを立てる (要件 6 の tombstone)。
 *
 * 既に立っていれば時刻を動かさない。「いつ消えたか」は最初に気付いた時点が正しく、
 * 閲覧のたびに更新すると意味を失う。
 *
 * ライブのフラグ (`live_since` — ADR 0037) も同じ文で下ろす。凍結した作品はもう
 * 進まないので、作者がエディタを開いたままでも「いま作っています」ではない。
 */
export async function markGistDeleted(
  db: D1Database,
  id: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches
          SET gist_deleted_at = ?, revision_checked_at = ?, live_since = NULL,
              studio_live_since = NULL, studio_live_auto = 0
        WHERE id = ? AND gist_deleted_at IS NULL`
    )
    .bind(now, now, id)
    .run();
}

/**
 * Gist の ID から作品を引いて凍結する (#982)。要求の外の同期 (`gist-sync.ts`) が、Gist が
 * 消えたと確かめたときに使う。作品と Gist は 1 対 1 (`gist_id` の UNIQUE)。
 */
export async function markGistDeletedByGist(
  db: D1Database,
  gistId: string,
  now: number
): Promise<void> {
  const row = await db
    .prepare(`SELECT id FROM sketches WHERE gist_id = ?`)
    .bind(gistId)
    .first<{ id: string }>();
  if (row !== null) await markGistDeleted(db, row.id, now);
}

/**
 * 言葉で公開作品を引く (Phase 5 の検索 / ADR 0020)。
 *
 * `match` は FTS5 の MATCH 式で、組み立ては `lib/sketches/search.ts` が持つ。
 * **ここへ利用者の生の入力を渡してはいけない** — MATCH は `OR` や `*` を構文として
 * 読むので、素通しすると打った字が演算子として効き、`"` 1 つで構文エラーになる。
 *
 * 選定は `listPublicSketches` と同条件 (公開・書き出し済み・tombstone でない)。
 * **索引には限定公開も入っている**が、絞りは `sketches` 側でやるので一覧には出ない。
 * 索引から公開範囲を外してあるのは、公開範囲を変えるたびに索引を書き直さずに
 * 済ませるため (`visibility` は検索語ではない)。
 *
 * 並びは他の一覧と同じ更新順にする。FTS5 の `rank` (bm25) は語の珍しさで並べるが、
 * trigram の索引が数えているのは 3 文字の窓の出現数なので、**利用者に説明できる
 * 順序にならない**。関連度で並べるなら、まず何を関連とみなすかを決める必要がある。
 *
 * `sketch_search` に別名を付けない。**MATCH の左辺に取れるのは表の名前だけ**で、
 * 別名を書くと `no such column` で落ちる (他の一覧が `s` を使っているのに合わせて
 * `f` と書きたくなるが、ここだけは書けない)。
 */
export async function searchPublicSketches(
  db: D1Database,
  match: string,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<SketchWithOwner>> {
  const after = beforeClause(before);
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketch_search
         JOIN sketches s ON s.id = sketch_search.sketch_id
         JOIN users u ON u.id = s.owner_id
        WHERE sketch_search MATCH ?
          AND ${LISTED_SKETCH}
          ${after.sql}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(match, ...after.binds, limit + 1)
    .all<SketchWithOwnerRow>();

  return toPage(
    results.map((row) => ({
      ...toSketch(row),
      ownerLogin: row.owner_login,
      ownerAvatarUrl: row.owner_avatar_url,
    })),
    limit
  );
}

/** 作品に付いているタグ (Phase 5)。作者が並べた順に返す。 */
export async function listTagsForSketch(
  db: D1Database,
  sketchId: string
): Promise<string[]> {
  const { results } = await db
    .prepare(
      "SELECT tag FROM sketch_tags WHERE sketch_id = ? ORDER BY position"
    )
    .bind(sketchId)
    .all<{ tag: string }>();

  return results.map((row) => row.tag);
}

/**
 * タグを付け替える (Phase 5)。持ち主でなければ何も起きず false。
 *
 * **差分ではなく全置換。** タグは 5 個までの短い並びで、順番も持ち物のうちなので、
 * 「どれを消してどれを足すか」を送らせるより送り直す方が食い違いが起きない。
 *
 * 1 度の `batch()` にまとめる (D1 の batch はトランザクション)。**途中で落ちると
 * タグが消えただけの状態が残る**のを避けるため、消す側と足す側を分けない。
 * 所有の確認も SQL の中でやる — 引いてから比べる形にすると、比べ忘れた経路が 1 つでも
 * あれば他人の作品を書き換えられる (この表は `owner_id` を持たないので、
 * 毎回 `sketches` を経由して絞る)。
 *
 * `updated_at` は進める。タグ付けは作者が作品に手を入れた出来事で、一覧の並びが
 * それで動くのは筋が通っている (サムネイルを撮り直しただけの `setThumbnailRevision`
 * とは違う)。
 */
export async function replaceTags(
  db: D1Database,
  sketchId: string,
  ownerId: number,
  tags: readonly string[],
  now: number
): Promise<boolean> {
  const results = await db.batch([
    // 1 文目の changes が「持ち主だったか」を兼ねる。タグが 0 個のときも
    // 答えが出るよう、数を数えるのは DELETE ではなくこちら。
    db
      .prepare(
        `UPDATE sketches SET updated_at = ?
          WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`
      )
      .bind(now, sketchId, ownerId),
    db
      .prepare(
        `DELETE FROM sketch_tags
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND owner_id = ?)`
      )
      .bind(sketchId, ownerId),
    ...tags.map((tag, index) =>
      db
        .prepare(
          `INSERT INTO sketch_tags (sketch_id, tag, position)
             SELECT id, ?, ? FROM sketches WHERE id = ? AND owner_id = ?`
        )
        .bind(tag, index, sketchId, ownerId)
    ),
  ]);

  return (results[0]?.meta.changes ?? 0) > 0;
}

/**
 * 親のタグを派生へ引き継ぐ (Phase 4-3 のフォーク)。
 *
 * 派生は親の主題を引き継いでいるのが普通で、付け直しから始めさせる理由が無い。
 * 要らなければ作者が外せる。呼び出すのは作品を作った直後なので、所有の確認は
 * 呼び出し側が済ませている。
 */
export async function copyTags(
  db: D1Database,
  fromSketchId: string,
  toSketchId: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sketch_tags (sketch_id, tag, position)
         SELECT ?, tag, position FROM sketch_tags WHERE sketch_id = ?`
    )
    .bind(toSketchId, fromSketchId)
    .run();
}

/**
 * そのタグが付いた公開作品を新しい順に (Phase 5 のタグ別一覧)。
 *
 * 選定は `listPublicSketches` と同条件 (公開・書き出し済み・tombstone でない) に
 * タグの結合が加わるだけ。**限定公開はタグを持てるが一覧には出ない** — 出せば
 * 「URL を知る人だけ」の前提が崩れる。
 */
export async function listPublicSketchesByTag(
  db: D1Database,
  tag: string,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<SketchWithOwner>> {
  const after = beforeClause(before);
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketch_tags t
         JOIN sketches s ON s.id = t.sketch_id
         JOIN users u ON u.id = s.owner_id
        WHERE t.tag = ?
          AND ${LISTED_SKETCH}
          ${after.sql}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(tag, ...after.binds, limit + 1)
    .all<SketchWithOwnerRow>();

  return toPage(
    results.map((row) => ({
      ...toSketch(row),
      ownerLogin: row.owner_login,
      ownerAvatarUrl: row.owner_avatar_url,
    })),
    limit
  );
}

/** 誰でも開ける公開の作品だけを引く (作品の系譜のページ — #1372)。それ以外は null。 */
export async function getOpenPublicSketch(
  db: D1Database,
  sketchId: string
): Promise<SketchWithOwner | null> {
  const row = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.id = ? AND ${openPublicSketch("s")}`
    )
    .bind(sketchId)
    .first<SketchWithOwnerRow>();
  return row === null ? null : toSketchWithOwner(row);
}

/**
 * 同じ作者の他の公開作品 (作品ページの関連作品の 1 つ目の棚 — UI 刷新 U-5)。
 *
 * 関連作品の選定は `listPublicSketches` と同じ 3 条件 (公開・書き出し済み・凍結して
 * いない)。**限定公開は出さない** — 作品ページは公開作品なら共有キャッシュで全員に
 * 配る HTML で、限定公開の作品を並べれば「URL を知る人だけ」の前提が崩れる。
 *
 * 同じ作品が 2 度出ないよう、**上に出うる作品を SQL で除く**:
 *
 * 1. 同じ作者 — 自分と、自分の派生 (系譜の木に出る — `lineage.ts`) を除く
 * 2. 同じタグ — 自分・同じ作者・自分の派生を除く。派生はタグを引き継ぐ (`copyTags`)
 *    ので、除かないと系譜と同じ作品が並ぶ
 */
export async function listOtherPublicSketchesByOwner(
  db: D1Database,
  ownerId: number,
  sketchId: string,
  limit: number
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.owner_id = ?
          AND s.id <> ?
          AND s.forked_from_sketch_id IS NOT ?
          AND ${LISTED_SKETCH}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(ownerId, sketchId, sketchId, limit)
    .all<SketchWithOwnerRow>();

  return results.map(toSketchWithOwner);
}

/**
 * 自分のタグのどれかが付いた、他の作者の公開作品 (関連作品の 2 つ目の棚)。
 * 除くものは `listOtherPublicSketchesByOwner` を参照。
 *
 * タグは作品ページに出ている全部を使う (どれか 1 つでも同じなら並べる)。**数えるのは
 * 自分のタグだけ**で、自分が限定公開でもタグは作品ページに出ている値なので漏れはない。
 *
 * 読み方 (`EXPLAIN QUERY PLAN` で確かめた): 同じタグの作品の ID の集まりを
 * `sketch_tags_tag` 索引で先に作り、公開作品を `sketches_public` の新しい順に読みながら
 * 突き合わせて、件数に達したら止まる。同じタグの作品が古いほど読む行が増えるが、
 * 公開作品の数の桁を超えない。重くなったら、タグ側から引いて並べ直す形に替える。
 */
export async function listPublicSketchesSharingTags(
  db: D1Database,
  sketchId: string,
  ownerId: number,
  limit: number
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.id IN (
                SELECT t.sketch_id
                  FROM sketch_tags t
                 WHERE t.tag IN (SELECT tag FROM sketch_tags WHERE sketch_id = ?)
              )
          AND s.owner_id <> ?
          AND s.forked_from_sketch_id IS NOT ?
          AND ${LISTED_SKETCH}
        ORDER BY s.updated_at DESC, s.id DESC
        LIMIT ?`
    )
    .bind(sketchId, ownerId, sketchId, limit)
    .all<SketchWithOwnerRow>();

  return results.map(toSketchWithOwner);
}

/** よく使われているタグと、それが付いた公開作品の数。 */
export interface PopularTag {
  readonly tag: string;
  readonly count: number;
}

/**
 * 公開作品によく付いているタグを、付いた作品の多い順に (UI 刷新 U-4 のチップの行)。
 * 同数はタグの字順で、並びを毎回同じにする。
 *
 * **数えるのは一覧に出る作品だけ** (`listPublicSketchesByTag` と同じ 3 条件)。限定公開に
 * だけ付いたタグを並べると、押した先が空のタグを見せ、限定公開の作品があることも
 * 漏らす。
 *
 * タグの表を全件まとめる問い合わせで、索引では絞れない。トップ・一覧・タグ別は
 * `popularTags` でこの集計を 60 秒共有する (#797)。
 * 作品が増えて重くなったら、閲覧数の集計と同じく日次の Cron で数えて置く形に移す。
 */
export async function listPopularTags(
  db: D1Database,
  limit: number
): Promise<PopularTag[]> {
  const { results } = await db
    .prepare(
      `SELECT t.tag AS tag, COUNT(*) AS n
         FROM sketch_tags t
         JOIN sketches s ON s.id = t.sketch_id
        WHERE ${LISTED_SKETCH}
        GROUP BY t.tag
        ORDER BY n DESC, t.tag ASC
        LIMIT ?`
    )
    .bind(limit)
    .all<{ tag: string; n: number }>();

  return results.map((row) => ({ tag: row.tag, count: row.n }));
}

/**
 * 削除を受けるかの判断に要る状態 (`lib/sketches/deletion.ts`)。**tombstone も引く。**
 *
 * `getSketch` は tombstone を「無い」と答えるので、二度目の削除を冪等に返すにはこれが要る。
 */
export async function getDeletionSubject(
  db: D1Database,
  id: string
): Promise<DeletionSubject | null> {
  const row = await db
    .prepare(`SELECT owner_id, deleted_at FROM sketches WHERE id = ?`)
    .bind(id)
    .first<{
      owner_id: number;
      deleted_at: number | null;
    }>();
  if (row === null) return null;
  return {
    ownerId: row.owner_id,
    deletedAt: row.deleted_at,
  };
}

/**
 * 作品を消す (#165 / ADR 0026、#387 / ADR 0060)。tombstone が立ったら、その作品の
 * Gist ID を返す。
 *
 * 凍結しているかは問わない。凍結していない作品の Gist は GitHub に残し、触らない
 * (ADR 0060)。tombstone は `gist_id` を持ち続けるので、同じ Gist は別の作品に
 * 付けられない (`gist_id` の UNIQUE)。
 *
 * 配る版 (`current_revision`) とライブのフラグ (`live_since`) も外す。R2 のコピーは消える
 * ので配る版はもう無く、凍結していない作品はライブ中のことがある (ADR 0037)。
 *
 * 行は tombstone として残し (0015 のコメント)、名前・説明・タグと、履歴とアセット参照の
 * 台帳を消す。台帳から `blob_refs` と `gist_blobs` が消えるので、ほかに参照の無いアセットは回収
 * (`ORPHAN_CONDITION`) の対象になる。R2 のコピーは呼び出し側が `purgeSketchContent`
 * で消す。
 *
 * 1 つの batch (トランザクション) で書く。2 文目以降は**この呼び出しが立てた tombstone**
 * (`deleted_at = now`) を条件にするので、条件を満たさず tombstone が立たなかったときは
 * 何も消さない。
 */
export async function deleteSketch(
  db: D1Database,
  id: string,
  ownerId: number,
  now: number
): Promise<string | null> {
  const tombstone = `SELECT gist_id FROM sketches WHERE id = ? AND deleted_at = ?`;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE sketches
            SET deleted_at = ?, title = '', description = '',
                thumbnail_revision = NULL, thumbnail_layout = NULL,
                motion_thumbnail = NULL,
                current_revision = NULL, live_since = NULL,
                studio_live_since = NULL, studio_live_auto = 0,
                published_revision = NULL, sealed_through = NULL,
                published_thumbnail_revision = NULL,
                published_thumbnail_layout = NULL,
                published_motion_thumbnail = NULL,
                published_listing_hold = NULL,
                updated_at = ?
          WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`
      )
      .bind(now, now, id, ownerId),
    db
      .prepare(
        `DELETE FROM sketch_tags
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    // いいねの行も消す (ADR 0033 の「影響」)。tombstone は誰にも見えないので件数も
    // 0 に戻す。
    db
      .prepare(
        `DELETE FROM sketch_reactions
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    db
      .prepare(
        `UPDATE sketches SET like_count = 0 WHERE id = ? AND deleted_at = ?`
      )
      .bind(id, now),
    // 閲覧数も同じ (ADR 0033 の決定 4)。日ごとの行を消し、合計を 0 に戻す。消した後に
    // Cron が集計する分は、tombstone には書かれない (`views-store.ts` の `UPSERT_DAY`)。
    db
      .prepare(
        `DELETE FROM sketch_daily_views
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    db
      .prepare(
        `UPDATE sketches SET view_count = 0 WHERE id = ? AND deleted_at = ?`
      )
      .bind(id, now),
    // 編集の回 (#447 / ADR 0156 決定 4)。版の台帳と同じく履歴なので一緒に落とす。
    db
      .prepare(
        `DELETE FROM sketch_edit_sessions
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    // 編集の回ごとの静止画 (#1040 / ADR 0156 決定 5)。画像は `purgeSketchContent` が消す。
    db
      .prepare(
        `DELETE FROM sketch_stills
          WHERE sketch_id IN (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    db
      .prepare(`DELETE FROM gist_revisions WHERE gist_id IN (${tombstone})`)
      .bind(id, now),
    db
      .prepare(`DELETE FROM blob_refs WHERE gist_id IN (${tombstone})`)
      .bind(id, now),
    db
      .prepare(`DELETE FROM gist_blobs WHERE gist_id IN (${tombstone})`)
      .bind(id, now),
    // 片付けた版の月の印 (#748)。版の台帳から写したものなので、台帳と一緒に落とす。
    db
      .prepare(`DELETE FROM gist_save_months WHERE gist_id IN (${tombstone})`)
      .bind(id, now),
    // まだ Gist へ送っていない版 (#982 / #908 の決定 2)。消した作品の版を後から送らない。
    // 控え (`gist_outbox`) は外部キーの CASCADE で一緒に消える。
    db
      .prepare(`DELETE FROM gist_sync_state WHERE gist_id IN (${tombstone})`)
      .bind(id, now),
    // プロフィールの見出しに選んでいたら、選んだことも消す (#493 の決定)。限定公開・凍結と
    // 違い、消した作品は戻らない。
    db
      .prepare(
        `UPDATE users SET headline_sketch_id = NULL
          WHERE headline_sketch_id IN
                (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    // エディタに当てるのをやめる (#491)。
    db
      .prepare(
        `UPDATE users SET editor_sketch_id = NULL
          WHERE editor_sketch_id IN
                (SELECT id FROM sketches WHERE id = ? AND deleted_at = ?)`
      )
      .bind(id, now),
    db.prepare(tombstone).bind(id, now),
  ]);

  if ((results[0]?.meta.changes ?? 0) === 0) return null;
  const row = results[results.length - 1]?.results[0] as
    { gist_id?: string | null } | undefined;
  return row?.gist_id ?? null;
}

/** R2 の掃除が済んでいない tombstone (Cron の再処理)。古いものから。 */
export async function listUnpurgedDeletions(
  db: D1Database,
  limit: number
): Promise<{ id: string; gistId: string | null }[]> {
  const { results } = await db
    .prepare(
      `SELECT id, gist_id FROM sketches
        WHERE deleted_at IS NOT NULL AND content_purged_at IS NULL
        ORDER BY deleted_at
        LIMIT ?`
    )
    .bind(limit)
    .all<{ id: string; gist_id: string | null }>();
  return results.map((row) => ({ id: row.id, gistId: row.gist_id }));
}

/** tombstone の R2 を消し終えたフラグを立てる。 */
export async function markContentPurged(
  db: D1Database,
  id: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches SET content_purged_at = ?
        WHERE id = ? AND deleted_at IS NOT NULL AND content_purged_at IS NULL`
    )
    .bind(now, id)
    .run();
}
