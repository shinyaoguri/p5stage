/**
 * 作品ごとに最新 N 版と「止めた版」だけを残し、それより古い版のコピーを片付ける
 * (#700 / ADR 0109 決定 2・5)。
 *
 * p5stage は版のコピー (R2 `gists/<gistId>/<rev>.json`) と台帳 (`gist_revisions` /
 * `blob_refs`) を無期限に持っていた (ADR 0016)。保存は実行のたびに走るので、量が版の数に
 * 比例し続ける。N より古い版は作者の Gist から取れる (#701) ので、ここで手放す。
 *
 * - **残す版**: 台帳の新しい方から N 版 (`REVISION_RETENTION`) と、止めた版 — 今の版
 *   (`current_revision`)・作品の顔 (`published_revision`)・スタジオに出した・加えた版
 *   (`studio_entries.added_revision`)。止めた版は N の外でも残す (主催が締切の時点の版を
 *   見るのは、作者が Gist を消した後でも止めない)。**まだ Gist へ送っていない版**
 *   (`gist_outbox` — #982) も止めた版に数える。コピーがここにしか無く、消すと履歴から失われる
 * - **凍結した作品** (Gist が消えた — ADR 0026) は止めた版だけを残し、`gist_blobs` を落とす
 *   (決定 5)。Gist が無いので古い版はもう取れず、作品ページも過去の版を出さない。止めた版の
 *   `blob_refs` は残るので、そのアセットは回収されない
 * - **まとめて受け取った版は、組ごと消す** (#913 / ADR 0913)。中身が 1 つのオブジェクトに入っている
 *   ので、組の版が全部 N の外に出て、どれも止めた版でなくなるまで残す。N を超えて残るのは、
 *   止めた版の無い作品では最大で 1 組分
 * - **消す順は R2 → D1** (ADR 0015 / 0027)。台帳だけ消えてコピーが残ると、リビジョン台帳の
 *   バックフィルが拾い直す。逆 (コピーだけ消えて台帳が残る) なら、次の起動が消し直す
 * - 消す版の `blob_refs` は、消す前に `gist_blobs` へ写す。マイグレーション 0048 からデプロイ
 *   までの間に古い Worker が書いた参照は `blob_refs` にしか無く、写さずに消すとその版の
 *   アセットが回収される (ADR 0109 実装時の注記)
 * - 参照の行を持つ版 (持ち主 — `refs_revision` / ADR 0145) を消すときは、その行を使っている
 *   版が残る間は `blob_refs` の行を残す。使う版が無くなった回で消す
 * - 消す版を保存した月は、消す前に `gist_save_months` へ写す (#748)。プロフィールの年表の
 *   「手を入れた月」は版の保存時刻から作るので、写さずに消すとその月が年表から欠ける
 *
 * 走るのは日次の Cron からだけ。**保存の経路では消さない** — 保存の失敗と片付けの失敗を
 * 混ぜない (決定 2)。
 *
 * **1 起動の仕事は件数ではなく予算で切る** (#799 / ADR 0133)。作品を ID の順に
 * `pageSize` ずつ引き、その束の消す版をまとめて選び、R2 の削除 1 回と D1 の batch 1 回で
 * 片付ける (これを「回」と呼ぶ)。1 回は D1 3 クエリ・R2 1 回。D1 の予算 (`queryBudget`) か
 * 実時間の目安 (`timeBudgetMs`) が尽きるか、最後の作品まで見終えたら止める
 * (上限は `RETENTION_LIMITS`)。1 作品の消す版が 1 回に収まらなければ、次の回が同じ作品から続ける。
 */

import { env } from "cloudflare:workers";

import { tokyoDate } from "../users/activity";

import { packKey, revisionKey } from "./revision-store";
import {
  RECENT_RETENTION_LIMIT,
  recentSince,
  REVISION_RETENTION,
} from "./revision-view";

/** 1 起動の上限。テストは小さくした値を渡して、複数回の起動を短く回す。 */
export interface RetentionLimits {
  /** このジョブが 1 起動で使ってよい D1 のクエリ数 (batch は 1 — ADR 0047)。 */
  readonly queryBudget: number;
  /** 1 回で見る作品の数。 */
  readonly pageSize: number;
  /** 1 回で消す版の数。R2 の 1 回の削除 (1,000 件) に収める。 */
  readonly revisionLimit: number;
  /** 実時間の目安。過ぎたら次の回に入らない (入った回は終える)。 */
  readonly timeBudgetMs: number;
}

/**
 * 本番の上限。D1 は #700 のときの 103 クエリ (ADR 0047 の追記) の内に収め、日次 Cron の
 * 合計を変えない。回は最大 (100 − 2) / 3 = 32 で、R2 の削除も 32 回まで。
 */
export const RETENTION_LIMITS: RetentionLimits = {
  queryBudget: 100,
  pageSize: 50,
  revisionLimit: 900,
  timeBudgetMs: 60_000,
};

/** 1 回の D1 のクエリ数 (候補 1 + 消す版の選び出し 1 + 台帳の片付けの batch 1)。 */
export const ROUND_QUERIES = 3;

/** 続きの位置の読み 1 と書き 1。 */
export const STATE_QUERIES = 2;

/** 続きの位置 (`gc_state`)。最後まで片付け終えた作品の ID。 */
const CURSOR_KEY = "revision_retention_cursor";

/** 今の周回を先頭から始めた時刻 (`gc_state`)。周回にかかった時間を測る。 */
const LAP_KEY = "revision_retention_lap_started_at";

/** 先頭から。どの作品 ID よりも前に並ぶ値。 */
const CURSOR_START = "";

/** 片付けを見に行く作品。 */
export interface RetentionCandidate {
  readonly id: string;
  readonly gistId: string;
  /** Gist が消えて凍結しているか。 */
  readonly frozen: boolean;
}

/**
 * 台帳の行 `r` が止めた版か、止めた版と同じ組にあるか (`s` は `sketches` の別名)。候補の絞り込みと、
 * 消す版の選び出しの両方が使う。
 *
 * 組の仲間は、止めた版の側から主キーで引いて `pack` を比べる。まだ送っていない版は古い順に控えから
 * 消えるので、組のどれかが残っていれば最後の版 (`r.pack`) も残っている。
 */
const PINNED = `(r.revision IS s.current_revision
             OR r.revision IS s.published_revision
             OR EXISTS (SELECT 1 FROM studio_entries e
                         WHERE e.sketch_id = s.id
                           AND e.added_revision = r.revision)
             OR EXISTS (SELECT 1 FROM gist_outbox o
                         WHERE o.gist_id = r.gist_id
                           AND o.revision = COALESCE(r.pack, r.revision))
             OR (r.pack IS NOT NULL
                 AND (EXISTS (SELECT 1 FROM gist_revisions m
                               WHERE m.gist_id = r.gist_id
                                 AND m.revision IN (s.current_revision, s.published_revision)
                                 AND m.pack = r.pack)
                      OR EXISTS (SELECT 1 FROM studio_entries e
                                   JOIN gist_revisions m
                                     ON m.gist_id = r.gist_id
                                    AND m.revision = e.added_revision
                                  WHERE e.sketch_id = s.id
                                    AND m.pack = r.pack))))`;

/** 作品 `s` の台帳の、新しい方から `n` + 1 番目の行。`n` 版以下なら行が無い。 */
const nthNewest = (n: string): string => `SELECT n.created_at, n.revision
                         FROM gist_revisions n
                        WHERE n.gist_id = s.gist_id
                        ORDER BY n.created_at DESC, n.revision DESC
                        LIMIT 1 OFFSET ${n}`;

/**
 * 作品 `s` の、窓 (`recentSince` のコメント) の外のいちばん新しい行。新しい方から N 版の外で、
 * 24 時間より前に載ったか、新しい方から `RECENT_RETENTION_LIMIT` 版の外にある行。`?2` が N、
 * `?4` が 24 時間前、`?5` が直近の上限。窓の外が無ければ行が無い。
 *
 * どちらの条件も、ある行が満たせばそれより古い行も満たすので、1 行決めればそれ以前がすべて窓の外に
 * なる。並びは索引 `gist_revisions_order` (0057) と同じで、読むのは索引の N + 1 行・
 * `RECENT_RETENTION_LIMIT` + 1 行と、24 時間前から先の N 行まで (`+` は、範囲を時刻の方で
 * 引かせる印)。
 */
const EDGE = `SELECT created_at, revision FROM (
                  SELECT * FROM (
                    SELECT k.created_at, k.revision
                      FROM (${nthNewest("?2")}) AS b
                      CROSS JOIN gist_revisions k
                     WHERE k.gist_id = s.gist_id
                       AND k.created_at < ?4
                       AND (+k.created_at, +k.revision) <= (b.created_at, b.revision)
                     ORDER BY k.created_at DESC, k.revision DESC
                     LIMIT 1)
                  UNION ALL
                  SELECT * FROM (${nthNewest("?5")}))
                 ORDER BY created_at DESC, revision DESC
                 LIMIT 1`;

/**
 * 台帳の行 `r` が窓の外にあるか。組の版なら、組の最後の版 (いちばん新しい) も窓の外にあること。
 * `edge` は窓の外のいちばん新しい行を返す文。無ければ NULL になって偽になる。
 */
const beyondKept = (
  edge: string
): string => `(r.created_at, r.revision) <= (${edge})
                AND NOT EXISTS (SELECT 1 FROM gist_revisions h
                                 WHERE h.gist_id = r.gist_id
                                   AND h.revision = r.pack
                                   AND NOT (h.created_at, h.revision) <= (${edge}))`;

/**
 * 見に行く作品を、ID の順に `after` の続きから引く。
 *
 * - 削除した作品 (tombstone) は除く。あちらは `purge.ts` が Gist ごと消す
 * - **消せる版が実際にある作品だけ** — N 版の外に、止めた版でない行があるもの。N を
 *   超えた分がすべて止めた版の作品 (たとえばスタジオに出した後で 100 回以上保存した作品)
 *   は引かない。#700 の足切り (N 行を超えるか) ではこれが周回のたびに候補に残り、回の枠を
 *   埋めていた (#799)
 * - 凍結した作品は、止めた版以外の行か `gist_blobs` の行が残っているもの
 */
export async function listRetentionCandidates(
  db: D1Database,
  after: string,
  limit: number,
  now: number
): Promise<RetentionCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.gist_id, s.gist_deleted_at
         FROM sketches s
        WHERE s.id > ?1
          AND s.gist_id IS NOT NULL
          AND s.deleted_at IS NULL
          AND CASE WHEN s.gist_deleted_at IS NULL
                THEN EXISTS (SELECT 1 FROM gist_revisions r
                              WHERE r.gist_id = s.gist_id
                                AND ${beyondKept(EDGE)}
                                AND NOT ${PINNED})
                ELSE EXISTS (SELECT 1 FROM gist_blobs b
                              WHERE b.gist_id = s.gist_id)
                  OR EXISTS (SELECT 1 FROM gist_revisions r
                              WHERE r.gist_id = s.gist_id
                                AND NOT ${PINNED})
              END
        ORDER BY s.id
        LIMIT ?3`
    )
    .bind(
      after,
      REVISION_RETENTION,
      limit,
      recentSince(now),
      RECENT_RETENTION_LIMIT
    )
    .all<{
      readonly id: string;
      readonly gist_id: string;
      readonly gist_deleted_at: number | null;
    }>();

  return results.map((row) => ({
    id: row.id,
    gistId: row.gist_id,
    frozen: row.gist_deleted_at !== null,
  }));
}

/** 消す版。保存した時刻は年表の印 (`gist_save_months`) へ写すのに使う。 */
export interface ExpiredRevision {
  readonly sketchId: string;
  readonly revision: string;
  /** 台帳の `created_at` (p5stage がコピーを持った時刻)。 */
  readonly createdAt: number;
  /** 参照の行を持つ版 (ADR 0145)。null なら自分が持ち主。 */
  readonly refsRevision: string | null;
  /** 中身の入っている組 (#913)。null なら版ごとのコピー。 */
  readonly pack: string | null;
}

/**
 * 消す版の R2 のキー。組は最後の版を消すときに消す。消す版は古い順に選ぶので、1 回に収まらず組の
 * 途中で切れても、先に消えるのは台帳の行だけで、残りの版の中身は残る。
 */
export function copyKeys(
  gistId: string,
  expired: readonly Pick<ExpiredRevision, "revision" | "pack">[]
): string[] {
  return expired.flatMap(({ revision, pack }) => {
    if (pack === null) return [revisionKey(gistId, revision)];
    return pack === revision ? [packKey(gistId, pack)] : [];
  });
}

/**
 * 束の作品の消す版を、作品 ID の順・作品の中は古い順にまとめて選ぶ (1 クエリ)。
 * 消す版は、台帳の新しい方から N 行 (凍結なら 0 行) の外で、止めた版でないもの。
 *
 * 凍結した作品とそうでない作品を UNION ALL の 2 本に分けるのは、N 版の外の判定を索引の
 * 範囲の検索に乗せるため (OR でつなぐと行ごとに副問い合わせを解き直す)。どちらも
 * 並びどおりに出るので、SQLite は並べ替えずに 2 本を合わせ、`limit` で読み止める。
 *
 * 窓の端は作品ごとに先に 1 度だけ決める (`edges`)。組の版は、行ごとに組の最後の版と比べるので、
 * その場で決めると同じ端を消す版の数だけ数え直す。
 */
export async function listExpiredRevisions(
  db: D1Database,
  candidates: readonly RetentionCandidate[],
  limit: number,
  now: number
): Promise<ExpiredRevision[]> {
  if (candidates.length === 0) return [];
  const { results } = await db
    .prepare(
      `WITH edges (id, revision, created_at) AS MATERIALIZED (
         SELECT m.id, m.revision,
                (SELECT v.created_at FROM gist_revisions v
                  WHERE v.gist_id = m.gist_id AND v.revision = m.revision)
           FROM (SELECT s.id, s.gist_id,
                        (SELECT revision FROM (${EDGE})) AS revision
                   FROM sketches s
                  WHERE s.id IN (SELECT value FROM json_each(?1))
                    AND s.gist_deleted_at IS NULL
                  LIMIT -1) AS m)
       SELECT sketch_id, revision, created_at, refs_revision, pack FROM (
         SELECT s.id AS sketch_id, r.revision, r.created_at, r.refs_revision, r.pack
           FROM sketches s
           JOIN gist_revisions r ON r.gist_id = s.gist_id
          WHERE s.id IN (SELECT value FROM json_each(?1))
            AND s.gist_deleted_at IS NULL
            AND ${beyondKept(
              "SELECT e.created_at, e.revision FROM edges e WHERE e.id = s.id"
            )}
            AND NOT ${PINNED}
         UNION ALL
         SELECT s.id, r.revision, r.created_at, r.refs_revision, r.pack
           FROM sketches s
           JOIN gist_revisions r ON r.gist_id = s.gist_id
          WHERE s.id IN (SELECT value FROM json_each(?1))
            AND s.gist_deleted_at IS NOT NULL
            AND NOT ${PINNED})
        ORDER BY sketch_id, created_at, revision
        LIMIT ?3`
    )
    .bind(
      JSON.stringify(candidates.map((candidate) => candidate.id)),
      REVISION_RETENTION,
      limit,
      recentSince(now),
      RECENT_RETENTION_LIMIT
    )
    .all<{
      readonly sketch_id: string;
      readonly revision: string;
      readonly created_at: number;
      readonly refs_revision: string | null;
      readonly pack: string | null;
    }>();

  return results.map((row) => ({
    sketchId: row.sketch_id,
    revision: row.revision,
    createdAt: row.created_at,
    refsRevision: row.refs_revision,
    pack: row.pack,
  }));
}

/** 1 回で片付ける分。 */
export interface RetentionRound {
  /** 見終えた作品 (束の先頭から)。続きの位置はこの最後の作品まで進める。 */
  readonly done: readonly RetentionCandidate[];
  /** 消す版が `limit` に達して、まだ残っているかもしれない作品。次の回が続ける。 */
  readonly partial: RetentionCandidate | null;
  /** 消す版。作品ごとに束ねてある。 */
  readonly groups: readonly {
    readonly candidate: RetentionCandidate;
    readonly expired: readonly ExpiredRevision[];
  }[];
  /** `gist_blobs` を落とす凍結した作品。 */
  readonly frozen: readonly RetentionCandidate[];
}

/**
 * 束と選んだ版から、この回で片付ける分と、どこまで見終えたかを決める (純関数)。
 *
 * 選んだ版が `limit` に届いたら、最後の版の作品はまだ残っているかもしれない。その作品の
 * 選んだ分は消すが、見終えたことにはしない (次の回が同じ作品から続ける)。束のそれより
 * 後ろの作品は、この回では手を付けない。届かなければ束の全部を見終えた。
 */
export function planRound(
  candidates: readonly RetentionCandidate[],
  expired: readonly ExpiredRevision[],
  limit: number
): RetentionRound {
  const last = expired.at(-1);
  const partialIndex =
    expired.length >= limit && last !== undefined
      ? candidates.findIndex((candidate) => candidate.id === last.sketchId)
      : -1;
  const done =
    partialIndex === -1 ? candidates : candidates.slice(0, partialIndex);
  const partial =
    partialIndex === -1 ? null : (candidates[partialIndex] ?? null);
  const touched: readonly RetentionCandidate[] =
    partial === null ? done : [...done, partial];

  const bySketch = new Map<string, ExpiredRevision[]>();
  for (const entry of expired) {
    const list = bySketch.get(entry.sketchId) ?? [];
    list.push(entry);
    bySketch.set(entry.sketchId, list);
  }
  const groups = touched.flatMap((candidate) => {
    const list = bySketch.get(candidate.id);
    return list === undefined ? [] : [{ candidate, expired: list }];
  });
  // 凍結した作品は、消す版が無くても `gist_blobs` を落とす (続きの作品も、落とすのは
  // 何度でも同じ)。
  const frozen = touched.filter((candidate) => candidate.frozen);
  return { done, partial, groups, frozen };
}

/**
 * 消す版を、保存した月 (東京の暦) ごとの最後の保存にまとめる。年表の月の切り方
 * (`activity.ts`) と同じ暦で切る。
 */
export function lastSaveByMonth(
  expired: readonly Pick<ExpiredRevision, "createdAt">[]
): { readonly month: string; readonly lastSavedAt: number }[] {
  const byMonth = new Map<string, number>();
  for (const { createdAt } of expired) {
    const month = tokyoDate(createdAt).slice(0, 7);
    byMonth.set(month, Math.max(byMonth.get(month) ?? createdAt, createdAt));
  }
  return [...byMonth].map(([month, lastSavedAt]) => ({ month, lastSavedAt }));
}

/** `(gist_id, revision)` の組を JSON の配列で 1 つの束縛値に入れ、`IN` で引く。 */
const PAIRS = `(SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?) AS j)`;

/**
 * 消す版の参照の行を持ちうる版 — 消す版そのものと、消す版が指す持ち主 (`refs_revision` —
 * ADR 0145)。持ち主を指す版も自分の行を持つことがある (同じ版を書き直したとき) ので、
 * 両方を挙げる。
 */
function refOwners(expired: readonly ExpiredRevision[]): string[] {
  return [
    ...new Set(
      expired.flatMap(({ revision, refsRevision }) =>
        refsRevision === null ? [revision] : [revision, refsRevision]
      )
    ),
  ];
}

/**
 * 台帳を片付ける (1 batch = 1 クエリ)。R2 のコピーを消した後に呼ぶ。
 *
 * 版の組は JSON の配列 1 つで渡す (D1 の 1 文の束縛値 100 個に縛られず、作品をまたいで
 * 1 文で消せる)。どの文も主キーの索引で組を引く。
 *
 * 版ごとの参照 (`blob_refs`) は消す前に `gist_blobs` へ写す。凍結した作品は写さずに
 * `gist_blobs` を落とす (Gist から古い版を取ることはもう無い)。
 *
 * **参照の行は持ち主ごとに消す** (ADR 0145)。消す版の持ち主のうち、残る版がもう使って
 * いないものの行だけを落とす。持ち主の版が先に消えても、使う版が残る間は行が残る。
 * 使っているかは版の台帳を消した後の行で決めるので、参照を消す文はその後に置く。消す版の
 * ある Gist の台帳を 1 度だけ読む形にし、持ち主から引く索引は持たない (保存の書き込みを
 * 増やさない)。
 *
 * 消す版を保存した月は、凍結の有無によらず `gist_save_months` へ写す (#748)。同じ batch
 * なので、台帳から消えたのに印が無い、は起きない。印はその月の最後の保存を持つ
 * (古い版から順に消すので、後の起動ほど遅い時刻が来るが、順に頼らず大きい方を残す)。
 */
export async function forgetRevisions(
  db: D1Database,
  round: Pick<RetentionRound, "groups" | "frozen">
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  const marks = round.groups.flatMap(({ candidate, expired }) =>
    lastSaveByMonth(expired).map((mark) => [
      candidate.gistId,
      mark.month,
      mark.lastSavedAt,
    ])
  );
  if (marks.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO gist_save_months (gist_id, month, last_saved_at)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2
             FROM json_each(?) AS j
            WHERE true
           ON CONFLICT (gist_id, month) DO UPDATE
             SET last_saved_at = MAX(last_saved_at, excluded.last_saved_at)`
        )
        .bind(JSON.stringify(marks))
    );
  }
  const owners = (groups: RetentionRound["groups"]) =>
    JSON.stringify(
      groups.flatMap(({ candidate, expired }) =>
        refOwners(expired).map((revision) => [candidate.gistId, revision])
      )
    );
  const kept = round.groups.filter(({ candidate }) => !candidate.frozen);
  if (kept.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO gist_blobs (gist_id, sha256)
           SELECT DISTINCT gist_id, sha256 FROM blob_refs
            WHERE (gist_id, revision) IN ${PAIRS}`
        )
        .bind(owners(kept))
    );
  }
  if (round.groups.length > 0) {
    statements.push(
      db
        .prepare(
          `DELETE FROM gist_revisions WHERE (gist_id, revision) IN ${PAIRS}`
        )
        .bind(
          JSON.stringify(
            round.groups.flatMap(({ candidate, expired }) =>
              expired.map((entry) => [candidate.gistId, entry.revision])
            )
          )
        ),
      // 差集合を 1 段包むのは、`IN` の右辺が複合の SELECT だと主キーの索引に乗らず、
      // `blob_refs` を全部読むため。
      db
        .prepare(
          `DELETE FROM blob_refs
            WHERE (gist_id, revision) IN (
              SELECT gist_id, revision FROM (
                SELECT j.value ->> 0 AS gist_id, j.value ->> 1 AS revision
                  FROM json_each(?) AS j
                EXCEPT
                SELECT v.gist_id, COALESCE(v.refs_revision, v.revision)
                  FROM gist_revisions v
                 WHERE v.gist_id IN (SELECT value FROM json_each(?))))`
        )
        .bind(
          owners(round.groups),
          JSON.stringify(round.groups.map(({ candidate }) => candidate.gistId))
        )
    );
  }
  if (round.frozen.length > 0) {
    statements.push(
      db
        .prepare(
          `DELETE FROM gist_blobs
            WHERE gist_id IN (SELECT value FROM json_each(?))`
        )
        .bind(JSON.stringify(round.frozen.map((candidate) => candidate.gistId)))
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

/** 続きの位置と、今の周回を始めた時刻を読む (1 クエリ)。 */
async function readState(
  db: D1Database,
  now: number
): Promise<{ readonly cursor: string; readonly lapStartedAt: number }> {
  const { results } = await db
    .prepare(`SELECT key, value FROM gc_state WHERE key IN (?, ?)`)
    .bind(CURSOR_KEY, LAP_KEY)
    .all<{ readonly key: string; readonly value: string }>();
  const value = (key: string) => results.find((row) => row.key === key)?.value;
  const cursor = value(CURSOR_KEY) ?? CURSOR_START;
  const lap = Number(value(LAP_KEY));
  // 先頭から始める起動が、新しい周回の始まり。
  const lapStartedAt =
    cursor === CURSOR_START || !Number.isFinite(lap) ? now : lap;
  return { cursor, lapStartedAt };
}

/** 続きの位置と周回の始まりを書く (1 batch = 1 クエリ)。 */
async function writeState(
  db: D1Database,
  cursor: string,
  lapStartedAt: number,
  now: number
): Promise<void> {
  const upsert = `INSERT INTO gc_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;
  await db.batch([
    db.prepare(upsert).bind(CURSOR_KEY, cursor, now),
    db.prepare(upsert).bind(LAP_KEY, String(lapStartedAt), now),
  ]);
}

export interface RetentionReport {
  /** 見終えた作品の数 (消せる版があった作品と、`gist_blobs` が残っていた凍結作品)。 */
  readonly scanned: number;
  /** 版を消した作品の数。 */
  readonly cleaned: number;
  /** 消した版の数。 */
  readonly removed: number;
  /** 回の数 (= R2 の削除の回数の上限)。 */
  readonly rounds: number;
  /** 使った D1 のクエリ数 (batch は 1)。 */
  readonly queries: number;
  /** 使った R2 の削除の回数。 */
  readonly r2Deletes: number;
  /** 回の途中で失敗したか。続きの位置はその回の手前に留め、次の起動がやり直す。 */
  readonly failed: boolean;
  /** 最後の作品まで見終えたか。見終えたら次の起動は先頭から。 */
  readonly wrapped: boolean;
  /**
   * 今の周回を先頭から始めてからの時間 (見終えたなら、その周回にかかった時間)。
   * 周回の始まりより前に消せるようになった版は、その周回の終わりまでに片付く。
   */
  readonly lapMs: number;
  /** 止めた理由。 */
  readonly stoppedBy: "lap" | "queries" | "time" | "failure";
}

export interface RetentionOptions {
  readonly limits?: RetentionLimits;
  /** 実時間の目安を測る時計。既定は `Date.now`。 */
  readonly clock?: () => number;
}

/** 片付けを 1 回分走らせる。D1 と R2 は引数で受ける (テストが偽物を渡す)。 */
export async function retainRevisions(
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  options: RetentionOptions = {}
): Promise<
  RetentionReport & {
    readonly sketches: readonly string[];
    readonly error?: string;
  }
> {
  const limits = options.limits ?? RETENTION_LIMITS;
  const clock = options.clock ?? Date.now;
  const startedAt = clock();

  let queries = 1;
  const state = await readState(db, now);
  let r2Deletes = 0;
  let cursor = state.cursor;
  let scanned = 0;
  let removed = 0;
  let rounds = 0;
  let wrapped = false;
  let error: string | undefined;
  let stoppedBy: RetentionReport["stoppedBy"] = "lap";
  const touched = new Set<string>();

  for (;;) {
    // 回を始める前に、最後の書き込みの分まで予算が残っているかを見る。
    if (queries + ROUND_QUERIES + 1 > limits.queryBudget) {
      stoppedBy = "queries";
      break;
    }
    if (clock() - startedAt >= limits.timeBudgetMs) {
      stoppedBy = "time";
      break;
    }
    rounds += 1;
    try {
      // 数えるのは送る前 (失敗したクエリも上限に入る)。
      queries += 1;
      const candidates = await listRetentionCandidates(
        db,
        cursor,
        limits.pageSize,
        now
      );
      if (candidates.length === 0) {
        wrapped = true;
        break;
      }
      queries += 1;
      const expired = await listExpiredRevisions(
        db,
        candidates,
        limits.revisionLimit,
        now
      );
      const round = planRound(candidates, expired, limits.revisionLimit);

      const keys = round.groups.flatMap(({ candidate, expired: list }) =>
        copyKeys(candidate.gistId, list)
      );
      if (keys.length > 0) {
        // R2 → D1 の順。R2 で投げたら台帳は触らない (次の起動がやり直す)。
        r2Deletes += 1;
        await bucket.delete(keys);
      }
      if (round.groups.length > 0 || round.frozen.length > 0) {
        queries += 1;
        await forgetRevisions(db, round);
      }

      for (const { expired: list } of round.groups) removed += list.length;
      for (const group of round.groups) touched.add(group.candidate.id);
      scanned += round.done.length;
      const lastDone = round.done.at(-1);
      if (lastDone !== undefined) cursor = lastDone.id;
      if (round.partial === null && candidates.length < limits.pageSize) {
        wrapped = true;
        break;
      }
    } catch (caught) {
      // 位置はこの回の手前に留める。R2 だけ消えて台帳が残った版は、次の起動が選び直して
      // 消し直す (R2 の削除は、無いキーでも成功する)。
      error = caught instanceof Error ? caught.message : String(caught);
      stoppedBy = "failure";
      break;
    }
  }

  const lapMs = now - state.lapStartedAt;
  queries += 1;
  await writeState(
    db,
    wrapped ? CURSOR_START : cursor,
    state.lapStartedAt,
    now
  );

  return {
    scanned,
    cleaned: touched.size,
    removed,
    rounds,
    queries,
    r2Deletes,
    failed: error !== undefined,
    wrapped,
    lapMs,
    stoppedBy,
    sketches: [...touched],
    ...(error === undefined ? {} : { error }),
  };
}

/** 片付けを 1 回分走らせる (Cron)。 */
export async function runRevisionRetention(
  now: number
): Promise<RetentionReport> {
  const { sketches, error, ...report } = await retainRevisions(
    env.DB,
    env.CONTENT,
    now
  );
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  console.log(`revision-retention ${JSON.stringify({ ...report, sketches })}`);
  if (error !== undefined) {
    console.error(`revision-retention の回が失敗しました: ${error}`);
  }
  return report;
}
