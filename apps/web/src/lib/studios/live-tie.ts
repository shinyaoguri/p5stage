/**
 * 作品がスタジオに結び付いていて、ある人にスタジオのライブとして見せてよいか (#858 / ADR 0131)。
 *
 * 結び付きの線は ADR 0090 決定 2 のまま。次のどちらかに当たる作品だけを、作者と見る人が
 * 同じスタジオに所属しているときに結び付いているとみなす。
 *
 * - **見る人に見えるコレクションに出された作品** (出した作品・主催のピック)
 * - **見る人に見えるコレクションの雛形から直に派生した作品** (ADR 0058)
 *
 * **見える範囲の規則は SQL にもう一度書かない** (ADR 0090)。問い合わせは候補の行を引くだけで、
 * 準備中のコレクション・主催だけのコレクションで絞るのは `access.ts` の既存の関数。
 * スタジオのページ (`loadStudioPage`) と同じ規則で決まるので、棚に並ぶ作品と、ライブを
 * 見られる作品の線がずれない。
 *
 * 呼ぶのは 2 か所。
 *
 * - 閲覧者の入口 (`/api/sketches/:id/live`) と、編集中の版を返す経路 (`edit-visibility.ts`)
 *   — 見る人ごとに確かめる
 * - Durable Object の突き合わせ (`presence-store.ts`) — 作者本人を見る人として渡し、
 *   どこかのスタジオに結び付いているかだけを知る
 */

import type { Visibility } from "../sketches/sketch";
import { isEntryShown } from "./access";
import type { EntryKind, StudioRole } from "./studio";

/** 結び付きの候補 1 行。出した行なら `entry` が埋まり、雛形からの派生なら null。 */
export interface StudioTieCandidate {
  /** 見る人のそのスタジオでの立場。 */
  readonly role: StudioRole;
  readonly draft: boolean;
  readonly hostsOnly: boolean;
  readonly entry: {
    readonly kind: EntryKind;
    readonly addedBy: number;
    readonly exposed: boolean;
  } | null;
}

/**
 * 候補のどれかが、見る人に見える結び付きか。
 *
 * - 準備中のコレクションは主催にだけ見える (`visibleCollections` と同じ)
 * - 出された行は `isEntryShown` (主催だけのコレクションで他人が出した行は主催と出した本人にだけ)
 * - 雛形からの派生は、コレクションが見えれば結び付く (`pickStudioLive` と同じ)
 */
export function isTiedFor(
  candidates: readonly StudioTieCandidate[],
  viewerId: number,
  sketchVisibility: Visibility
): boolean {
  return candidates.some((candidate) => {
    if (candidate.draft && candidate.role !== "host") return false;
    if (candidate.entry === null) return true;
    return isEntryShown(candidate.role, viewerId, candidate.hostsOnly, {
      kind: candidate.entry.kind,
      addedBy: candidate.entry.addedBy,
      exposed: candidate.entry.exposed,
      sketchVisibility,
    });
  });
}

/** 結び付きを確かめるのに要る作品の状態。 */
export interface StudioTieSubject {
  readonly id: string;
  readonly ownerId: number;
  readonly visibility: Visibility;
  readonly forkedFromSketchId: string | null;
}

interface CandidateRow {
  readonly role: string;
  readonly draft: number;
  readonly hosts_only: number;
  readonly entry_kind: string | null;
  readonly entry_added_by: number | null;
  readonly entry_exposed: number | null;
}

/**
 * 結び付きの候補を引く。作者と見る人がともに所属している、削除されていないスタジオの
 * コレクションのうち、作品が出されているもの・作品の派生元を雛形にしているもの。
 *
 * 作者が除名されれば `studio_members` から行が消えるので、結び付きも切れる。
 */
export async function listStudioTieCandidates(
  db: D1Database,
  subject: StudioTieSubject,
  viewerId: number
): Promise<StudioTieCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT v.role AS role, c.draft AS draft, c.hosts_only AS hosts_only,
              e.kind AS entry_kind, e.added_by AS entry_added_by,
              e.exposed AS entry_exposed
         FROM studio_members v
         JOIN studios st ON st.id = v.studio_id AND st.deleted_at IS NULL
         JOIN studio_members o ON o.studio_id = v.studio_id AND o.user_id = ?
         JOIN studio_collections c ON c.studio_id = v.studio_id
         JOIN studio_entries e ON e.collection_id = c.id AND e.sketch_id = ?
        WHERE v.user_id = ?
       UNION ALL
       SELECT v.role, c.draft, c.hosts_only, NULL, NULL, NULL
         FROM studio_members v
         JOIN studios st ON st.id = v.studio_id AND st.deleted_at IS NULL
         JOIN studio_members o ON o.studio_id = v.studio_id AND o.user_id = ?
         JOIN studio_collections c ON c.studio_id = v.studio_id
              AND c.template_sketch_id = ?
        WHERE v.user_id = ?`
    )
    .bind(
      subject.ownerId,
      subject.id,
      viewerId,
      subject.ownerId,
      subject.forkedFromSketchId,
      viewerId
    )
    .all<CandidateRow>();
  return results.map((row) => ({
    // CHECK 制約が値を縛っている (migrations/0028)。
    role: row.role as StudioRole,
    draft: row.draft === 1,
    hostsOnly: row.hosts_only === 1,
    entry:
      row.entry_kind === null || row.entry_added_by === null
        ? null
        : {
            kind: row.entry_kind as EntryKind,
            addedBy: row.entry_added_by,
            exposed: row.entry_exposed === 1,
          },
  }));
}

/** その人に、作品をスタジオのライブとして見せてよいか (結び付いた所属者か)。 */
export async function isStudioTiedFor(
  db: D1Database,
  subject: StudioTieSubject,
  viewerId: number
): Promise<boolean> {
  return isTiedFor(
    await listStudioTieCandidates(db, subject, viewerId),
    viewerId,
    subject.visibility
  );
}
