/**
 * どの作品からも引けなくなった Gist の写しを回収する (#169 / ADR 0027)。
 *
 * 生まれたのは切り離し (detach — ADR 0012) の名残。`detachGist` は `sketches.gist_id` を
 * 落とすだけで、台帳 (`gist_revisions` / `blob_refs`) と R2 の `gists/<gistId>/` ・
 * `thumbs/<gistId>/` を残した。切り離しは ADR 0026 で廃止したので新しくは増えないが、
 * 既にあるものは誰にも配られないまま残っている。
 *
 * 「孤児」= 台帳に行があるのに、**どの作品の `gist_id` にも無い** Gist。削除した作品の
 * 墓石は `gist_id` を残すので孤児に入らない (あちらは `purge.ts` が片付ける)。
 *
 * **順番に意味がある** (アセットの回収 — ADR 0015 — と同じ形)。
 *
 * 1. 復活 (`reviveOrphanGists`) を回収より先に。猶予の間に取り込み直された (adopt)
 *    Gist の写しは、そのまま新しい作品の履歴になる
 * 2. 印 (`markOrphanGists`) を立ててから回収。猶予の間は数えるだけ
 * 3. 消すのは R2 → D1 の順。逆にすると台帳から消えて実体だけが残り、二度と見つけられない
 *
 * 台帳の行を消すと `blob_refs` も消えるので、ほかに参照の無いアセットは次の起動で
 * アセットの回収 (`ORPHAN_CONDITION`) に拾われる。
 */

import { env } from "cloudflare:workers";

import { graceMillis, orphanCutoff } from "../assets/gc-plan";

import { deleteGistContent } from "./purge";

/**
 * 1 回の起動で印を立てる上限。
 *
 * 台帳 2 表の Gist を舐めるので、多いほど 1 回が重い。取りこぼしは次の起動が拾う。
 */
const MARK_LIMIT = 200;

/**
 * 1 回の起動で回収する上限。1 件ごとに R2 の一覧と削除を 2 前置き分、D1 を 1 往復する。
 * 同じ Cron の中でアセットの回収とバックフィルも走るので、小さく取る。
 */
const SWEEP_LIMIT = 20;

/** 台帳に行がある Gist (写しの台帳と、アセット参照の台帳の和)。 */
const LEDGER_GISTS = `SELECT gist_id FROM gist_revisions
                      UNION
                      SELECT gist_id FROM blob_refs`;

/** その Gist を指す作品が無い。墓石 (`deleted_at`) も「指している」に数える。 */
const UNREFERENCED = (column: string) =>
  `NOT EXISTS (SELECT 1 FROM sketches s WHERE s.gist_id = ${column})`;

/** 孤児に印を立てる。立てた数を返す。既に印のあるものは触らない (猶予を振り出しに戻さない)。 */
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
 * 作品が付き直した Gist の印を消す。消した数を返す。
 *
 * 取り込み (adopt) は自分の Gist なら何度でも通るので、切り離した Gist を同じ人が
 * 取り込み直すことはある。そのとき残っていた写しと履歴は**新しい作品の履歴になる**
 * (台帳は Gist 主体 — ADR 0026 の 5)。件数の上限を持たないのは、取りこぼすと
 * 配っている写しを消すため。
 */
export async function reviveOrphanGists(db: D1Database): Promise<number> {
  const result = await db
    .prepare(
      `DELETE FROM orphan_gists WHERE NOT (${UNREFERENCED("orphan_gists.gist_id")})`
    )
    .run();

  return result.meta.changes ?? 0;
}

/** 猶予を過ぎた孤児。`cutoff` はこれ以前に印が付いたもの。古い順。 */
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
 * 取り込み直されたら、台帳は残る (印は次の起動の復活で消える)。そのとき消えた写しは
 * 配信が GitHub から埋め直す (ADR 0011 の fill)。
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
      .prepare(`DELETE FROM orphan_gists WHERE gist_id = ? AND ${unreferenced}`)
      .bind(gistId, gistId),
  ]);

  return (results[2]?.meta.changes ?? 0) > 0;
}

export interface OrphanGistGcReport {
  /** 印を消した (作品が付き直した) 数。 */
  readonly revived: number;
  /** 新しく印を立てた数。猶予の間はここに数えるだけで消さない。 */
  readonly marked: number;
  /** R2 と台帳から消した数。 */
  readonly collected: number;
  /** R2 は消したが、その間に作品が付き直して台帳を残した数。 */
  readonly stale: number;
  /** R2 の削除に失敗した数。印は残るので次の起動がやり直す。 */
  readonly failed: number;
}

/**
 * 回収を 1 回分走らせる (Cron)。
 *
 * 呼び出し側は**リビジョン台帳のバックフィルが済んでから**呼ぶ (`worker.ts`)。
 * 孤児は台帳から見つけるので、R2 にあって台帳に無い写しは見えない。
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
      // 1 件の失敗で残りを止めない。印も台帳も残っているので次の起動が拾う。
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
