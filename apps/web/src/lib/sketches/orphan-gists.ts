/**
 * どの作品からも引けなくなった Gist のコピーを回収する (#169 / ADR 0027)。
 *
 * 生まれたのは切り離し (detach — ADR 0012) の名残。`detachGist` は `sketches.gist_id` を
 * 落とすだけで、台帳 (`gist_revisions` / `blob_refs`) と R2 の `gists/<gistId>/` ・
 * `thumbs/<gistId>/` を残した。切り離しは ADR 0026 で廃止したので新しくは増えないが、
 * 既にあるものは誰にも配られないまま残っている。
 *
 * 回収するのはリビジョンのコピー (`gists/<gistId>/`) と台帳だけ。サムネイルの鍵は
 * 作品に移り (#445)、古い `thumbs/<gistId>/` はコードでは片付けない (移行の際に
 * まとめて消す — マイグレーション 0034 の注記)。
 *
 * 「孤児」= 台帳に行があるのに、**どの作品の `gist_id` にも無い** Gist。削除した作品の
 * tombstone は `gist_id` を残すので孤児に入らない (あちらは `purge.ts` が片付ける)。
 *
 * **順番に意味がある** (アセットの回収 — ADR 0015 — と同じ形)。
 *
 * 1. 復活 (`reviveOrphanGists`) を回収より先に。作品が指し直した Gist のコピーは消さない
 *    (取り込みをやめたので起きない場合だが、回収の前の守りとして残す — ADR 0115)
 * 2. マーク (`markOrphanGists`) を付けてから回収。猶予の間は数えるだけ
 * 3. 消すのは R2 → D1 の順。逆にすると台帳から消えて実体だけが残り、二度と見つけられない
 *
 * 台帳の行を消すと `blob_refs` と `gist_blobs` も消えるので、ほかに参照の無いアセットは次の起動で
 * アセットの回収 (`ORPHAN_CONDITION`) の対象になる。
 */

import { env } from "cloudflare:workers";

import { graceMillis, orphanCutoff } from "../assets/gc-plan";

import { deleteGistContent } from "./purge";

/**
 * 1 回の起動でマークを付ける上限。
 *
 * 台帳 2 表の Gist を走査するので、多いほど 1 回が重い。取りこぼしは次の起動が処理する。
 */
const MARK_LIMIT = 200;

/**
 * 1 回の起動で回収する上限。1 件ごとに R2 の一覧と削除を 2 前置き分、D1 へのクエリを
 * 1 回行う。同じ Cron の中でアセットの回収とバックフィルも走るので、小さく取る。
 */
const SWEEP_LIMIT = 20;

/** 台帳に行がある Gist (コピーの台帳と、アセット参照の台帳の和)。 */
const LEDGER_GISTS = `SELECT gist_id FROM gist_revisions
                      UNION
                      SELECT gist_id FROM blob_refs`;

/** その Gist を指す作品が無い。tombstone (`deleted_at`) も「指している」に数える。 */
const UNREFERENCED = (column: string) =>
  `NOT EXISTS (SELECT 1 FROM sketches s WHERE s.gist_id = ${column})`;

/**
 * 孤児にマークを付ける。付けた数を返す。既にマークのあるものは触らない (猶予を
 * 振り出しに戻さない)。
 */
export async function markOrphanGists(
  db: D1Database,
  now: number,
  limit: number
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO orphan_gists (gist_id, orphaned_at)
       SELECT g.gist_id, ? FROM (${LEDGER_GISTS}) g
        WHERE ${UNREFERENCED("g.gist_id")}
          AND NOT EXISTS (SELECT 1 FROM orphan_gists o WHERE o.gist_id = g.gist_id)
        LIMIT ?`
    )
    .bind(now, limit)
    .run();

  return result.meta.changes ?? 0;
}

/**
 * 作品が付き直した Gist のマークを外す。外した数を返す。
 *
 * 取り込み (adopt) で切り離した Gist を取り込み直すと、ここで作品が付き直した。取り込みは
 * やめた (ADR 0115) ので今は起きないが、回収の前に「どの作品も指していない」を確かめ直す
 * 安い守りとして残す。件数の上限を持たないのは、取りこぼすと配っているコピーを消すため。
 */
export async function reviveOrphanGists(db: D1Database): Promise<number> {
  const result = await db
    .prepare(
      `DELETE FROM orphan_gists WHERE NOT (${UNREFERENCED("orphan_gists.gist_id")})`
    )
    .run();

  return result.meta.changes ?? 0;
}

/** 猶予を過ぎた孤児。`cutoff` はこれ以前にマークが付いたもの。古い順。 */
export async function dueOrphanGists(
  db: D1Database,
  cutoff: number,
  limit: number
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT gist_id FROM orphan_gists
        WHERE orphaned_at <= ? AND ${UNREFERENCED("orphan_gists.gist_id")}
        ORDER BY orphaned_at
        LIMIT ?`
    )
    .bind(cutoff, limit)
    .all<{ readonly gist_id: string }>();

  return results.map((row) => row.gist_id);
}

/**
 * 台帳から Gist を落とす。落とせたら true。
 *
 * どの文も「作品が指していない」を条件にする。対象を引いてから R2 を消すまでの間に
 * 作品が指し直していたら、台帳は残る (マークは次の起動の復活で外れる)。そのとき消えた
 * コピーは配信が GitHub から埋め直す (ADR 0011 の fill)。
 */
export async function forgetOrphanGist(
  db: D1Database,
  gistId: string
): Promise<boolean> {
  const unreferenced = UNREFERENCED("?");
  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM gist_revisions WHERE gist_id = ? AND ${unreferenced}`
      )
      .bind(gistId, gistId),
    db
      .prepare(`DELETE FROM blob_refs WHERE gist_id = ? AND ${unreferenced}`)
      .bind(gistId, gistId),
    db
      .prepare(`DELETE FROM gist_blobs WHERE gist_id = ? AND ${unreferenced}`)
      .bind(gistId, gistId),
    db
      .prepare(
        `DELETE FROM gist_save_months WHERE gist_id = ? AND ${unreferenced}`
      )
      .bind(gistId, gistId),
    // 控え (`gist_outbox`) は外部キーの CASCADE で一緒に消える (#982)。
    db
      .prepare(
        `DELETE FROM gist_sync_state WHERE gist_id = ? AND ${unreferenced}`
      )
      .bind(gistId, gistId),
    db
      .prepare(`DELETE FROM orphan_gists WHERE gist_id = ? AND ${unreferenced}`)
      .bind(gistId, gistId),
  ]);

  return (results.at(-1)?.meta.changes ?? 0) > 0;
}

export interface OrphanGistGcReport {
  /** マークを外した (作品が付き直した) 数。 */
  readonly revived: number;
  /** 新しくマークを付けた数。猶予の間はここに数えるだけで消さない。 */
  readonly marked: number;
  /** R2 と台帳から消した数。 */
  readonly collected: number;
  /** R2 は消したが、その間に作品が付き直して台帳を残した数。 */
  readonly stale: number;
  /** R2 の削除に失敗した数。マークは残るので次の起動がやり直す。 */
  readonly failed: number;
}

/**
 * 回収を 1 回分走らせる (Cron)。
 *
 * 呼び出し側は**リビジョン台帳のバックフィルが済んでから**呼ぶ (`worker.ts`)。
 * 孤児は台帳から見つけるので、R2 にあって台帳に無いコピーは見えない。
 */
export async function runOrphanGistGc(
  now: number
): Promise<OrphanGistGcReport> {
  const revived = await reviveOrphanGists(env.DB);
  const marked = await markOrphanGists(env.DB, now, MARK_LIMIT);

  const cutoff = orphanCutoff(now, graceMillis(env.ASSET_GC_GRACE_HOURS));
  const due = await dueOrphanGists(env.DB, cutoff, SWEEP_LIMIT);

  let collected = 0;
  let stale = 0;
  let failed = 0;
  for (const gistId of due) {
    try {
      await deleteGistContent(gistId);
    } catch {
      // 1 件の失敗で残りを止めない。マークも台帳も残っているので次の起動が再処理する。
      failed += 1;
      continue;
    }
    if (await forgetOrphanGist(env.DB, gistId)) collected += 1;
    else stale += 1;
  }

  const report = { revived, marked, collected, stale, failed };
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  // 対象の Gist ID も出す。後から「履歴が消えた」と言われたときの手掛かりになる。
  console.log(`orphan-gist-gc ${JSON.stringify({ ...report, due })}`);
  return report;
}
