/**
 * 作者の Gist へまだ送っていない版の控え (#982 / ADR 0153)。D1 の読み書きだけを持つ。
 *
 * 版は受け取った時点でコミットの SHA が決まり (ADR 0152)、Gist へは後からまとめて push する。
 * それまでの間、**届いていない版がどれで、どの順に並ぶか**を覚えておくのがここの役目。
 *
 * - `gist_sync_state`: Gist に届いた先端 (`synced_revision`) と、送るのを止めた理由
 * - `gist_outbox`: 届いていない版。届いたら行を消す
 *
 * 並びは時刻ではなく**親子関係**で決める。時刻は秒までしかコミットに残らず、時計のずれでも
 * 入れ替わる (#908 の検証)。版の中身は R2 のコピーから読み、ここには持たない。
 *
 * 版を足すのは保存の経路 (`push-save.ts` — #1014)、送る側は `gist-sync.ts`。
 */

import type { SketchFiles } from "@p5stage/shared";

import {
  buildGitCommit,
  githubNoreplyIdentity,
  isGitSha,
  type GitCommit,
} from "../github/git-objects";
import { notHiddenSql } from "./hidden-sessions";

/** 作品のファイルのほかに、版のツリーへ入れるもの。 */
export interface OutboxExtras {
  /** p5stage が書くファイル (`LICENSE`・タイトルファイル)。名前 → 中身。 */
  readonly files: Readonly<Record<string, string>>;
  /** 中身を送らずに残すファイル。名前 → Gist にある blob の SHA (`GitCommitInput.kept`)。 */
  readonly kept: Readonly<Record<string, string>>;
}

/** 控えの版 1 つ。コミットを組み直すのに要るもののうち、作品のファイル以外の全部。 */
export interface OutboxEntry {
  readonly revision: string;
  readonly parent: string;
  readonly authorLogin: string;
  /** 版ができた時刻 (ミリ秒)。 */
  readonly committedAt: number;
  readonly extras: OutboxExtras;
}

/**
 * 送るのを止めた理由。どれも待っても直らないもので、Gist ごとに止める (作者のほかの作品は
 * 送り続ける)。止めている間も版は受け取り、控えに残る。
 *
 * - `diverged` Gist が p5stage の外で進んだ (直接の編集・別の送り手)。上書きしない
 * - `branch` Gist のブランチが 1 本ではない
 * - `missing_copy` R2 のコピーが読めない。間の版を飛ばして送ると履歴が欠ける
 * - `mismatch` 組み直したコミットの SHA が控えと違う。違う版を送ると版の URL が指す先が無くなる
 * - `rejected` GitHub が中身を受け付けなかった
 * - `gone` Gist が GitHub から消えた
 */
export type SyncStop =
  "diverged" | "branch" | "missing_copy" | "mismatch" | "rejected" | "gone";

export interface SyncState {
  readonly gistId: string;
  readonly userId: number;
  readonly syncedRevision: string;
  readonly stopped: SyncStop | null;
  readonly stoppedTip: string | null;
  /**
   * 同期の間ずっとツリーに残すファイル。名前 → Gist にある blob の SHA (#1020)。
   *
   * 中身を読めなかった作者のファイル (1MB 超・テキストでない)。p5stage は中身を持たないので、版ごとに
   * `OutboxExtras.kept` として写し、SHA だけでツリーへ入れる。
   */
  readonly kept: Readonly<Record<string, string>>;
}

/**
 * 版のコミットを組む。**受け取るときと送るときの両方がここを通る** — 組み方が 2 か所に
 * 分かれると、少しずれただけで SHA が合わなくなる。
 */
export function buildRevisionCommit(
  userId: number,
  files: SketchFiles,
  entry: Omit<OutboxEntry, "revision">
): Promise<GitCommit> {
  for (const name of Object.keys(entry.extras.files)) {
    if (Object.hasOwn(files, name)) {
      throw new Error(
        `p5stage が書くファイルが作品のファイルと重なる: ${name}`
      );
    }
  }
  return buildGitCommit({
    files: { ...files, ...entry.extras.files },
    kept: entry.extras.kept,
    parent: entry.parent,
    author: githubNoreplyIdentity(userId, entry.authorLogin),
    time: entry.committedAt,
    message: "",
  });
}

/**
 * Gist の同期を始める (または、今の Gist の先端から始め直す)。`syncedRevision` は、今 Gist に
 * あると確かめた版。始められたら true。
 *
 * **控えに版が残っている間は先端を動かさない。** 動かすと、残った版の親がどこにも
 * つながらなくなる。止めていた理由は、始め直せたときに消す。
 *
 * `kept` はその先端で中身を読めなかったファイルの blob の SHA (`SyncState.kept`)。先端と一緒に
 * 書き換える (始め直した Gist では、残すファイルも変わりうる)。
 */
export async function startSync(
  db: D1Database,
  gistId: string,
  userId: number,
  syncedRevision: string,
  now: number,
  kept: Readonly<Record<string, string>> = {}
): Promise<boolean> {
  for (const sha of Object.values(kept)) {
    if (!isGitSha(sha)) throw new Error(`残すファイルの SHA が不正: ${sha}`);
  }
  const result = await db
    .prepare(
      `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at, kept)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (gist_id) DO UPDATE
         SET synced_revision = excluded.synced_revision, kept = excluded.kept,
             stopped = NULL, stopped_tip = NULL, updated_at = excluded.updated_at
       WHERE gist_sync_state.user_id = excluded.user_id
         AND NOT EXISTS (SELECT 1 FROM gist_outbox o WHERE o.gist_id = excluded.gist_id)`
    )
    .bind(gistId, userId, syncedRevision, now, JSON.stringify(kept))
    .run();
  return result.meta.changes > 0;
}

/** 同期の状態。まだ始めていなければ null。 */
export async function readSyncState(
  db: D1Database,
  gistId: string
): Promise<SyncState | null> {
  const row = await db
    .prepare(
      `SELECT user_id, synced_revision, stopped, stopped_tip, kept
         FROM gist_sync_state WHERE gist_id = ?`
    )
    .bind(gistId)
    .first<{
      user_id: number;
      synced_revision: string;
      stopped: SyncStop | null;
      stopped_tip: string | null;
      kept: string;
    }>();
  return row === null
    ? null
    : {
        gistId,
        userId: row.user_id,
        syncedRevision: row.synced_revision,
        stopped: row.stopped,
        stoppedTip: row.stopped_tip,
        kept: JSON.parse(row.kept) as Record<string, string>,
      };
}

/** エディタに見せる同期の様子 (#1041)。 */
export interface SyncStatus {
  /** 控えにある (Gist に届いていない) 版の数。 */
  readonly pending: number;
  /** 送るのを止めた理由。止めていなければ null。 */
  readonly stopped: SyncStop | null;
}

/**
 * 控えの版の数と止めた理由を 1 文で読む。同期を始めていなければ null。
 *
 * 数えるのは Gist ごとの控えの行で、主キー `(gist_id, revision)` の範囲を数えるだけ。
 * 保存のたびと、エディタが届いたかを確かめ直すたびに引く。
 */
export async function readSyncStatus(
  db: D1Database,
  gistId: string
): Promise<SyncStatus | null> {
  const row = await db
    .prepare(
      `SELECT t.stopped,
              (SELECT COUNT(*) FROM gist_outbox o WHERE o.gist_id = t.gist_id)
                AS pending
         FROM gist_sync_state t
        WHERE t.gist_id = ?`
    )
    .bind(gistId)
    .first<{ stopped: SyncStop | null; pending: number }>();
  return row === null
    ? null
    : { pending: Number(row.pending), stopped: row.stopped };
}

/**
 * 今の最後の版 (控えの末尾。控えが空なら Gist に届いた先端)。同期を始めていなければ null。
 *
 * 次の保存の親になる版で、エディタが編集元として持つべき版でもある (#1014)。控えは
 * `(gist_id, parent)` が一意で枝分かれしないので、子を持たない行は 1 つしか無い。
 */
export async function lastRevision(
  db: D1Database,
  gistId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT COALESCE(
                (SELECT o.revision FROM gist_outbox o
                  WHERE o.gist_id = t.gist_id
                    AND NOT EXISTS (SELECT 1 FROM gist_outbox c
                                     WHERE c.gist_id = o.gist_id
                                       AND c.parent = o.revision)),
                t.synced_revision) AS revision
         FROM gist_sync_state t
        WHERE t.gist_id = ?`
    )
    .bind(gistId)
    .first<{ revision: string }>();
  return row?.revision ?? null;
}

/**
 * その版がまだ Gist に届いていないか (控えにあるか)。同期していない Gist では常に false。
 *
 * 古い版の一覧 (`older-revisions.ts`) が、Gist の一覧に無い起点を「届いていない版」と
 * 「知らない版」に分けるのに使う (#1015)。
 */
export async function isPendingRevision(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS pending FROM gist_outbox WHERE gist_id = ? AND revision = ?`
    )
    .bind(gistId, revision)
    .first();
  return row !== null;
}

/** 古い版を Gist の一覧から取るときの、同期の側の様子 (`readSyncTip`)。 */
export interface SyncTip {
  /** Gist に届いた先端。 */
  readonly syncedRevision: string;
  /** 渡した版がまだ Gist に届いていないか。 */
  readonly pending: boolean;
}

/**
 * Gist に届いた先端と、その版がまだ控えにあるかを **1 文で**読む。同期を始めていなければ null。
 *
 * 2 文に分けると間に同期が終わりうる。「まだ控えにある」と読んだ後で先へ進んだ先端を読むと、
 * 伏せている版を「その版より古い」と取り違える。
 */
export async function readSyncTip(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<SyncTip | null> {
  const row = await db
    .prepare(
      `SELECT t.synced_revision,
              EXISTS (SELECT 1 FROM gist_outbox o
                       WHERE o.gist_id = t.gist_id AND o.revision = ?2) AS pending
         FROM gist_sync_state t
        WHERE t.gist_id = ?1`
    )
    .bind(gistId, revision)
    .first<{ synced_revision: string; pending: number }>();
  return row === null
    ? null
    : { syncedRevision: row.synced_revision, pending: row.pending === 1 };
}

/** 控えの版 1 つ。時刻は見せるためのもの (`revision-log.ts` の `shownAt`)。 */
export interface PendingRevision {
  readonly revision: string;
  readonly createdAt: number;
}

/**
 * 控えにある版のうち、台帳で `below` より古いものを新しい順に `limit` 件まで (#1173)。
 *
 * 台帳の窓 (最新 N 版) に入りきらない未同期の版を、古い版の一覧に並べるのに使う。
 * `visibleThrough` は作者以外に見せてよい境 (`listRevisions` と同じ。`undefined` は絞らない)。
 * `below` が台帳に無ければ空。
 */
export async function listPendingBelow(
  db: D1Database,
  gistId: string,
  below: string,
  limit: number,
  visibleThrough: number | null | undefined,
  sketchId: string
): Promise<PendingRevision[]> {
  if (visibleThrough === null || limit <= 0) return [];
  const { results } = await db
    .prepare(
      `SELECT r.revision, COALESCE(r.ran_at, r.created_at) AS shown_at
         FROM gist_revisions r
        WHERE r.gist_id = ?1
          AND (r.created_at, r.revision) < (
                SELECT b.created_at, b.revision FROM gist_revisions b
                 WHERE b.gist_id = ?1 AND b.revision = ?2)
          AND r.created_at <= ?3
          AND EXISTS (SELECT 1 FROM gist_outbox o
                       WHERE o.gist_id = r.gist_id AND o.revision = r.revision)
          AND ${notHiddenSql("?5", "r.revision", "r.created_at")}
        ORDER BY r.created_at DESC, r.revision DESC
        LIMIT ?4`
    )
    .bind(
      gistId,
      below,
      visibleThrough ?? Number.MAX_SAFE_INTEGER,
      limit,
      sketchId
    )
    .all<{ revision: string; shown_at: number }>();
  return results.map((row) => ({
    revision: row.revision,
    createdAt: row.shown_at,
  }));
}

/** 止めていない Gist の控えに、送っていない版がある作者か (ログインで送信を再開する)。 */
export async function hasPendingSync(
  db: D1Database,
  userId: number
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS pending FROM gist_sync_state t
        WHERE t.user_id = ? AND t.stopped IS NULL
          AND EXISTS (SELECT 1 FROM gist_outbox o WHERE o.gist_id = t.gist_id)
        LIMIT 1`
    )
    .bind(userId)
    .first();
  return row !== null;
}

/** 控えに足した結果。 */
export type AppendResult =
  /** 足した。 */
  | "added"
  /** 同じ版を既に受け取っている (再送)。重ねずに成功として扱う。 */
  | "duplicate"
  /** 親が最後の版ではない。別のタブが先に保存した・同期を始めていない。 */
  | "conflict";

/**
 * 版を控えに足す (親子の順。1 版以上)。**全部足すか、1 つも足さないか**のどちらか (#913)。
 *
 * 先頭の版の親は「控えにある版」か「Gist に届いた先端」で、しかもまだ子を持たないもの、つまり
 * **今の最後の版**に限る。前半を条件に、後半を `(gist_id, parent)` の一意な索引に持たせるので、
 * 2 つのタブが同じ版の上で同時に保存しても片方だけが通る。控えの行数にも比例しない。条件に合わなければ
 * `parent` に NULL を書いて制約違反にし、トランザクションごと取り消す。
 *
 * `ledger` は台帳に載せる文 (`recordRevisionStatements`)。同じトランザクションの先に流すので、断った
 * 保存の版が台帳や版の一覧に現れることは無い。
 *
 * 呼ぶのは**中身を R2 へ書けた後**。コピーの無い版を控えに載せると、送るときに組み直せない。
 * `urgent` は最後の版に付ける (送るときは、それより前の版も一緒に届く)。
 */
export async function appendToOutbox(
  db: D1Database,
  gistId: string,
  userId: number,
  entries: readonly OutboxEntry[],
  urgent: boolean,
  ledger: readonly D1PreparedStatement[] = []
): Promise<AppendResult> {
  const head = entries.at(-1);
  if (head === undefined) throw new Error("控えに載せる版が無い");
  if (entries.some((e) => !isGitSha(e.revision) || !isGitSha(e.parent))) {
    throw new Error("控えに載せる版の SHA が不正");
  }
  try {
    await db.batch([
      ...ledger,
      ...entries.map((entry) =>
        db
          .prepare(
            `INSERT INTO gist_outbox
               (gist_id, revision, parent, author_login, committed_at, urgent, extras)
             SELECT ?1, ?2,
                    CASE WHEN EXISTS (
                           SELECT 1 FROM gist_sync_state t
                            WHERE t.gist_id = ?1 AND t.user_id = ?8
                              AND (t.synced_revision = ?3
                                   OR EXISTS (SELECT 1 FROM gist_outbox p
                                               WHERE p.gist_id = ?1 AND p.revision = ?3)))
                         THEN ?3 END,
                    ?4, ?5, ?6, ?7`
          )
          .bind(
            gistId,
            entry.revision,
            entry.parent,
            entry.authorLogin,
            entry.committedAt,
            urgent && entry === head ? 1 : 0,
            JSON.stringify(entry.extras),
            userId
          )
      ),
    ]);
    return "added";
  } catch (error) {
    // 条件に合わなかったのか、D1 の不調かを、読み直して分ける。受け取り済みの版の再送なら、控えに
    // あるか、もう Gist に届いて先端になっている。
    const known = await db
      .prepare(
        `SELECT t.synced_revision = ?2
                  OR EXISTS (SELECT 1 FROM gist_outbox o
                              WHERE o.gist_id = ?1 AND o.revision = ?2) AS known
           FROM gist_sync_state t
          WHERE t.gist_id = ?1 AND t.user_id = ?3`
      )
      .bind(gistId, head.revision, userId)
      .first<{ known: number }>();
    if (known === null) return "conflict";
    if (known.known === 1) return "duplicate";
    if ((await lastRevision(db, gistId)) !== entries[0]?.parent) {
      return "conflict";
    }
    throw error;
  }
}

/**
 * その版までを間隔を待たずに送るよう印を付ける (手動保存・提出・編集の終了)。控えに無ければ
 * (もう届いている) 何もしない。付けたら true。
 */
export async function markUrgent(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE gist_outbox SET urgent = 1 WHERE gist_id = ? AND revision = ?`
    )
    .bind(gistId, revision)
    .run();
  return result.meta.changes > 0;
}

/** 次に送る Gist。 */
export interface DueGist {
  readonly gistId: string;
  readonly syncedRevision: string;
  /** 待たずに送る版が控えにあるか。 */
  readonly urgent: boolean;
}

/**
 * 作者の Gist のうち、次に送るもの。無ければ null。
 *
 * 急ぎの版がある Gist を先に、その中では古い版を待たせている順に選ぶ。止めた Gist は
 * 選ばない (1 つの作品の競合で、ほかの作品の同期を止めない)。
 */
export async function nextDueGist(
  db: D1Database,
  userId: number
): Promise<DueGist | null> {
  const row = await db
    .prepare(
      `SELECT t.gist_id, t.synced_revision, MAX(o.urgent) AS urgent
         FROM gist_sync_state t
         JOIN gist_outbox o ON o.gist_id = t.gist_id
        WHERE t.user_id = ? AND t.stopped IS NULL
        GROUP BY t.gist_id
        ORDER BY urgent DESC, MIN(o.committed_at), t.gist_id
        LIMIT 1`
    )
    .bind(userId)
    .first<{ gist_id: string; synced_revision: string; urgent: number }>();
  return row === null
    ? null
    : {
        gistId: row.gist_id,
        syncedRevision: row.synced_revision,
        urgent: row.urgent === 1,
      };
}

/** 届いた先端から、親子をたどって古い順に `limit` 版まで読む。 */
export async function readOutbox(
  db: D1Database,
  gistId: string,
  syncedRevision: string,
  limit: number
): Promise<OutboxEntry[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE chain (n, revision) AS (
         SELECT 1, o.revision FROM gist_outbox o
          WHERE o.gist_id = ?1 AND o.parent = ?2
         UNION ALL
         SELECT c.n + 1, o.revision
           FROM chain c
           JOIN gist_outbox o ON o.gist_id = ?1 AND o.parent = c.revision
          WHERE c.n < ?3
       )
       SELECT o.revision, o.parent, o.author_login, o.committed_at, o.extras
         FROM chain c
         JOIN gist_outbox o ON o.gist_id = ?1 AND o.revision = c.revision
        ORDER BY c.n`
    )
    .bind(gistId, syncedRevision, limit)
    .all<{
      revision: string;
      parent: string;
      author_login: string;
      committed_at: number;
      extras: string;
    }>();
  return results.map((row) => ({
    revision: row.revision,
    parent: row.parent,
    authorLogin: row.author_login,
    committedAt: row.committed_at,
    extras: JSON.parse(row.extras) as OutboxExtras,
  }));
}

/**
 * 控えの版の ID だけを、届いた先端から親子をたどって古い順に全部読む。中身 (`extras`) は持たないので、
 * 版が溜まった Gist でも軽い (#1219)。先端につながらない版は含まない。
 */
export async function listOutboxRevisions(
  db: D1Database,
  gistId: string,
  syncedRevision: string
): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT revision, parent FROM gist_outbox WHERE gist_id = ?`)
    .bind(gistId)
    .all<{ revision: string; parent: string }>();
  const children = new Map(results.map((row) => [row.parent, row.revision]));
  const chain: string[] = [];
  let next = children.get(syncedRevision);
  while (next !== undefined && chain.length < results.length) {
    chain.push(next);
    next = children.get(next);
  }
  return chain;
}

/** 控えの版 1 つの、書き出しに要る分 (#1226)。 */
export interface UnsyncedRevision {
  readonly revision: string;
  /** 版ができた時刻 (ミリ秒)。 */
  readonly committedAt: number;
}

/**
 * 控えの版を、古い順に**全部**並べる (#1226)。同期を始めていない・控えが空なら空。
 *
 * 作者が手元へ取り出すためのもので、送る順 (`listOutboxRevisions`) と違い、届いた先端につながらない
 * 版も落とさない。控えが壊れているときほど要るので、つながる版の後ろへ時刻の順に付ける。
 */
export async function listUnsyncedRevisions(
  db: D1Database,
  gistId: string
): Promise<UnsyncedRevision[]> {
  const { results } = await db
    .prepare(
      `SELECT o.revision, o.parent, o.committed_at, t.synced_revision
         FROM gist_outbox o
         JOIN gist_sync_state t ON t.gist_id = o.gist_id
        WHERE o.gist_id = ?
        ORDER BY o.committed_at, o.revision`
    )
    .bind(gistId)
    .all<{
      revision: string;
      parent: string;
      committed_at: number;
      synced_revision: string;
    }>();
  const children = new Map(results.map((row) => [row.parent, row]));
  const ordered = new Set<(typeof results)[number]>();
  let next = children.get(results[0]?.synced_revision ?? "");
  while (next !== undefined && !ordered.has(next)) {
    ordered.add(next);
    next = children.get(next.revision);
  }
  for (const row of results) ordered.add(row);
  return [...ordered].map((row) => ({
    revision: row.revision,
    committedAt: row.committed_at,
  }));
}

/**
 * 送った版が Gist に届いた。先端を進め、届いた版だけを控えから消す (1 つのトランザクション)。
 *
 * 消すのは渡された版だけなので、送っている間に足された版は残る。先端が `from` から
 * 動いていれば (作品の削除など) 先端の更新も控えの削除も空振りする。
 *
 * **作品の表示には触れない** (#1173)。区切りは同期を待たずに済んでいて (`seal.ts`)、ここで顔を
 * 書くと、遅れて届いた古い版が先へ進んだ顔を巻き戻しうる。
 */
export async function completeSync(
  db: D1Database,
  gistId: string,
  from: string,
  revisions: readonly string[],
  now: number
): Promise<void> {
  const to = revisions.at(-1);
  if (to === undefined) return;
  await db.batch([
    db
      .prepare(
        `UPDATE gist_sync_state SET synced_revision = ?1, updated_at = ?2
            WHERE gist_id = ?3 AND synced_revision = ?4`
      )
      .bind(to, now, gistId, from),
    db
      .prepare(
        `DELETE FROM gist_outbox
            WHERE gist_id = ?1 AND revision IN (SELECT value FROM json_each(?2))
              AND EXISTS (SELECT 1 FROM gist_sync_state t
                           WHERE t.gist_id = ?1 AND t.synced_revision = ?3)`
      )
      .bind(gistId, JSON.stringify(revisions), to),
  ]);
}

/** Gist の同期を止め、理由を残す。控えの版は消さない。 */
export async function stopSync(
  db: D1Database,
  gistId: string,
  reason: SyncStop,
  tip: string | null,
  now: number
): Promise<void> {
  await db
    .prepare(
      `UPDATE gist_sync_state SET stopped = ?, stopped_tip = ?, updated_at = ?
        WHERE gist_id = ?`
    )
    .bind(reason, tip, now, gistId)
    .run();
}

/**
 * 止めた同期を、控えも先端も変えずに再開する (#1219)。作者が止めた理由を直した後に使う。
 * 読んだときの理由のまま止まっているときだけ外す。外せたら true。
 */
export async function resumeSync(
  db: D1Database,
  gistId: string,
  userId: number,
  reason: SyncStop,
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE gist_sync_state
          SET stopped = NULL, stopped_tip = NULL, updated_at = ?
        WHERE gist_id = ? AND user_id = ? AND stopped = ?`
    )
    .bind(now, gistId, userId, reason)
    .run();
  return result.meta.changes > 0;
}

/**
 * 控えに版が残っていて、今なら送れる作者 (有効なセッションがある)。日次の Cron が DO を起こす。
 *
 * ふつうは DO の alarm が送り切るので空になる。ログアウトしたままの作者は引かない — 起こしても
 * 送れず、件数の枠だけを埋める。`before` より新しい版しか無い作者も、DO が今まさに送っている
 * 途中なので引かない。
 */
export async function listStalledAuthors(
  db: D1Database,
  before: number,
  now: number,
  limit: number
): Promise<number[]> {
  const { results } = await db
    .prepare(
      `SELECT t.user_id
         FROM gist_outbox o
         JOIN gist_sync_state t ON t.gist_id = o.gist_id
        WHERE t.stopped IS NULL AND o.committed_at < ?1
          AND EXISTS (SELECT 1 FROM sessions s
                       WHERE s.user_id = t.user_id AND s.expires_at > ?2)
        GROUP BY t.user_id
        ORDER BY MIN(o.committed_at)
        LIMIT ?3`
    )
    .bind(before, now, limit)
    .all<{ user_id: number }>();
  return results.map((row) => row.user_id);
}

/** 長く届いていない版の量 (`countLongUnsynced`)。 */
export interface LongUnsynced {
  readonly revisions: number;
  readonly authors: number;
  /** その中でいちばん古い版の時刻 (ミリ秒)。無ければ null。 */
  readonly oldest: number | null;
}

/**
 * `before` より前にできて、まだ Gist に届いていない版を数える (#1226)。止めた Gist と、ログアウトした
 * ままの作者の分も数える。**数えるだけで、消さない** — 期限で消さないと決めたので (ADR 0153 の追記)、
 * 溜まり方をここで見張る。
 */
export async function countLongUnsynced(
  db: D1Database,
  before: number
): Promise<LongUnsynced> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS revisions, COUNT(DISTINCT t.user_id) AS authors,
              MIN(o.committed_at) AS oldest
         FROM gist_outbox o
         JOIN gist_sync_state t ON t.gist_id = o.gist_id
        WHERE o.committed_at < ?`
    )
    .bind(before)
    .first<LongUnsynced>();
  return row ?? { revisions: 0, authors: 0, oldest: null };
}
