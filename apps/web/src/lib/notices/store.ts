/**
 * お知らせを読むときに求める (#1558 / ADR 0444)。
 *
 * 知らせの行は書かず、ライブの旗・コレクション・出された作品の行から引く。`userId` には
 * セッションの本人だけを渡す。
 */

import { toSketchCards } from "../sketches/card";
import type { SketchWithOwner } from "../sketches/sketch";
import {
  LIVE_SKETCH_CONDITION,
  SKETCH_COLUMNS,
  toSketchWithOwner,
  type SketchWithOwnerRow,
} from "../sketches/store";
import { studioCollectionPath } from "../studios/paths";

import {
  DEADLINE_LEAD_MS,
  isLiveUnread,
  memberNotice,
  NOTICE_WINDOW_MS,
  sortNotices,
  type MemberCollection,
  type Notice,
} from "./notice";

/** この人に見せてよい機能。段階で閉じているものは引かない。 */
export interface NoticeSources {
  readonly live: boolean;
  readonly studios: boolean;
}

/** 見てよいスタジオ `st`。閉じた・消した・運営が止めたスタジオのことは知らせない。 */
const NOTICE_STUDIO = `st.deleted_at IS NULL AND st.archived_at IS NULL
          AND st.moderation_hold IS NOT 'hidden'`;

interface CollectionRow {
  readonly id: string;
  readonly title: string;
  readonly studioId: string;
  readonly studioTitle: string;
  readonly imageSketchId: string | null;
}

type MemberRow = CollectionRow &
  Omit<MemberCollection, "entered"> & { readonly entered: number };

interface EntriesRow extends CollectionRow {
  readonly at: number;
  readonly fresh: number;
}

export async function listNotices(
  db: D1Database,
  userId: number,
  now: number,
  sources: NoticeSources,
  thumbnailOrigin: string | null
): Promise<Notice[]> {
  const seen = await db
    .prepare("SELECT seen_at FROM notice_seen WHERE user_id = ?")
    .bind(userId)
    .first<{ seen_at: number }>();
  const [live, studios] = await Promise.all([
    sources.live ? liveNotices(db, userId, thumbnailOrigin) : [],
    sources.studios
      ? studioNotices(
          db,
          userId,
          now,
          seen?.seen_at ?? 0,
          sources.live,
          thumbnailOrigin
        )
      : [],
  ]);
  return sortNotices([...live, ...studios]);
}

/** フォロー中の人のライブ。1 人につき、最後に始めた 1 つだけ。 */
async function liveNotices(
  db: D1Database,
  userId: number,
  thumbnailOrigin: string | null
): Promise<Notice[]> {
  // `CROSS JOIN` で、数の少ないライブ中の作品 (部分索引 `sketches_live`) から引かせる。
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS}, u.login AS owner_login,
              u.avatar_url AS owner_avatar_url, f.live_seen_at
         FROM sketches s
        CROSS JOIN follows f ON f.follower_id = ? AND f.followee_id = s.owner_id
         JOIN users u ON u.id = s.owner_id
        WHERE ${LIVE_SKETCH_CONDITION}
        ORDER BY s.live_since DESC, s.id`
    )
    .bind(userId)
    .all<SketchWithOwnerRow & { readonly live_seen_at: number }>();

  const authors = new Set<number>();
  return results.flatMap((row): Notice[] => {
    const sketch = toSketchWithOwner(row);
    const [card] = toSketchCards([sketch], thumbnailOrigin, true);
    if (
      card === undefined ||
      card.href === null ||
      sketch.liveSince === null ||
      authors.has(sketch.ownerId)
    )
      return [];
    authors.add(sketch.ownerId);
    return [
      {
        kind: "live",
        at: sketch.liveSince,
        unread: isLiveUnread(sketch.liveSince, row.live_seen_at),
        href: card.href,
        title: card.title,
        from: card.ownerLogin,
        avatarUrl: card.ownerAvatarUrl,
        imageUrl: card.thumbnailUrl,
        deadlineAt: null,
        fresh: 0,
      },
    ];
  });
}

/** 所属するスタジオの知らせ。メンバーには回のこと、主催には出された作品のこと。 */
async function studioNotices(
  db: D1Database,
  userId: number,
  now: number,
  seenAt: number,
  showLive: boolean,
  thumbnailOrigin: string | null
): Promise<Notice[]> {
  const since = now - NOTICE_WINDOW_MS;
  const [member, host] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.title, st.id AS studioId, st.title AS studioTitle,
                m.joined_at AS joinedAt, c.shown_at AS shownAt,
                c.opens_at AS opensAt, c.deadline_at AS deadlineAt,
                EXISTS (SELECT 1 FROM studio_entries e
                         WHERE e.collection_id = c.id AND e.kind = 'entry'
                           AND e.added_by = m.user_id) AS entered,
                COALESCE(c.template_sketch_id,
                  (SELECT e.sketch_id FROM studio_entries e
                    WHERE e.collection_id = c.id AND e.kind = 'pick'
                    ORDER BY e.position IS NULL, e.position, e.added_at, e.sketch_id
                    LIMIT 1)) AS imageSketchId
           FROM studio_members m
           JOIN studios st ON st.id = m.studio_id AND ${NOTICE_STUDIO}
           JOIN studio_collections c ON c.studio_id = st.id AND c.draft = 0
          WHERE m.user_id = ? AND m.role = 'member'
            AND (c.shown_at > ? OR (c.deadline_at > ? AND c.deadline_at <= ?))`
      )
      .bind(userId, since, now, now + DEADLINE_LEAD_MS)
      .all<MemberRow>(),
    // `MAX` を選んだ行の `sketch_id` が返る (SQLite の決まり)。最後に出された作品の絵を使う。
    db
      .prepare(
        `SELECT c.id, c.title, st.id AS studioId, st.title AS studioTitle,
                MAX(e.added_at) AS at, SUM(e.added_at > ?) AS fresh,
                e.sketch_id AS imageSketchId
           FROM studio_members m
           JOIN studios st ON st.id = m.studio_id AND ${NOTICE_STUDIO}
           JOIN studio_collections c ON c.studio_id = st.id
           JOIN studio_entries e ON e.collection_id = c.id AND e.kind = 'entry'
           JOIN sketches s ON s.id = e.sketch_id AND s.deleted_at IS NULL
          WHERE m.user_id = ? AND m.role = 'host' AND e.added_by <> m.user_id
            AND e.added_at > MAX(?, m.joined_at)
          GROUP BY c.id`
      )
      .bind(seenAt, userId, since)
      .all<EntriesRow>(),
  ]);

  const planned = [
    ...member.results.flatMap((row) => {
      const plan = memberNotice({ ...row, entered: row.entered === 1 }, now);
      return plan === null
        ? []
        : [
            {
              row,
              ...plan,
              deadlineAt: plan.kind === "deadline" ? row.deadlineAt : null,
              fresh: 0,
            },
          ];
    }),
    ...host.results.map((row) => ({
      row,
      kind: "entries" as const,
      at: row.at,
      deadlineAt: null,
      fresh: row.fresh,
    })),
  ];
  const images = await thumbnailsOf(
    db,
    planned.map(({ row }) => row.imageSketchId),
    showLive,
    thumbnailOrigin
  );
  return planned.map(({ row, kind, at, deadlineAt, fresh }) => ({
    kind,
    at,
    unread: at > seenAt,
    href: studioCollectionPath(row.studioId, row.id),
    title: row.title,
    from: row.studioTitle,
    avatarUrl: null,
    imageUrl: images.get(row.imageSketchId ?? "") ?? null,
    deadlineAt,
    fresh,
  }));
}

/** 作品の顔のサムネイル。中身を出せない作品は返さない。 */
async function thumbnailsOf(
  db: D1Database,
  ids: readonly (string | null)[],
  showLive: boolean,
  thumbnailOrigin: string | null
): Promise<ReadonlyMap<string, string>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  // D1 の束縛の数に上限があるので、ID は JSON で 1 つにまとめて渡す。
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS}, u.login AS owner_login,
              u.avatar_url AS owner_avatar_url
         FROM sketches s JOIN users u ON u.id = s.owner_id
        WHERE s.id IN (SELECT value FROM json_each(?))
          AND s.published_revision IS NOT NULL AND s.gist_deleted_at IS NULL
          AND s.deleted_at IS NULL AND s.moderation_hold IS NULL`
    )
    .bind(JSON.stringify(wanted))
    .all<SketchWithOwnerRow>();
  const sketches: SketchWithOwner[] = results.map(toSketchWithOwner);
  return new Map(
    toSketchCards(sketches, thumbnailOrigin, showLive).flatMap((card) =>
      card.thumbnailUrl === null ? [] : [[card.id, card.thumbnailUrl] as const]
    )
  );
}

/**
 * `until` までのお知らせを見たことにする。ライブは、いま出ている人ごとに見た時刻を残す
 * (`LIVE_REGROUP_MS`)。古い画面から届いても、見た時刻は戻さない。
 */
export async function markNoticesSeen(
  db: D1Database,
  userId: number,
  until: number
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO notice_seen (user_id, seen_at) VALUES (?, ?)
         ON CONFLICT (user_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)`
      )
      .bind(userId, until),
    db
      .prepare(
        `UPDATE follows SET live_seen_at = MAX(live_seen_at, ?)
          WHERE follower_id = ? AND followee_id IN (
            SELECT s.owner_id FROM sketches s
             WHERE s.live_since <= ? AND ${LIVE_SKETCH_CONDITION})`
      )
      .bind(until, userId, until),
  ]);
}
