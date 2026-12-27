/**
 * ライブのフラグ (`sketches.live_since`) の読み書き (#205 / ADR 0037)。
 *
 * 書くのは Durable Object (`channel.ts`) だけ。判断は `presence.ts` の純ロジックが
 * 持ち、ここは D1 との読み書き。**書くのはライブの始まりと終わりの 2 回** — 作者がいる間
 * 周期的に呼ばれても、変わり目でなければ読むだけで終わる。
 */

import type { Visibility } from "../sketches/sketch";

import { NO_STUDIO_TIE, studioTieFor } from "../studios/live-tie";

import {
  canAttend,
  canBroadcast,
  canStudioBroadcast,
  canStudioShare,
  planLiveSince,
  planStudioLiveSince,
  type LiveSubject,
  type StudioLiveSubject,
} from "./presence";

/**
 * ライブ中として出してよい作品の条件 (`presence.ts` の `canBroadcast` と同じ)。
 *
 * 読んでから書くまでの間に作品が変わりうる (作者が別のタブで限定公開へ変えた) ので、
 * **立てる文そのものに条件を持たせる**。読んだ時点の判断だけを信じて書くと、
 * その隙間で限定公開になった作品にフラグが立つ。
 */
const BROADCASTABLE_SQL = `visibility = 'public'
          AND current_revision IS NOT NULL
          AND gist_deleted_at IS NULL
          AND deleted_at IS NULL`;

/**
 * スタジオのライブ (ADR 0131) にできる作品の条件。`presence.ts` の `canStudioBroadcast` と
 * 同じ。公開の条件 (`BROADCASTABLE_SQL`) とは公開範囲だけが違う。
 */
const STUDIO_BROADCASTABLE_SQL = `visibility = 'unlisted'
          AND current_revision IS NOT NULL
          AND gist_deleted_at IS NULL
          AND deleted_at IS NULL`;

/**
 * コレクションの「作業中を見せ合う」で自動で立てる回 (#859) の条件。`presence.ts` の
 * `canStudioShare` と同じで、公開範囲を問わない。公開のライブが立っている作品には立てない
 * (公開のライブが包む — 公開とスタジオの旗を同時に立てない)。
 */
const STUDIO_SHAREABLE_SQL = `current_revision IS NOT NULL
          AND gist_deleted_at IS NULL
          AND deleted_at IS NULL
          AND live_since IS NULL`;

interface LiveSubjectRow {
  readonly visibility: string;
  readonly current_revision: string | null;
  readonly gist_deleted_at: number | null;
  readonly live_since: number | null;
  readonly live_reactions: number | null;
  readonly studio_live_since?: number | null;
  readonly studio_live_auto?: number | null;
  readonly owner_id?: number;
  readonly forked_from_sketch_id?: string | null;
}

/** 突き合わせた後の姿。 */
export interface LiveState {
  /** この後、ライブ中か (公開のライブ — `live_since`)。 */
  readonly live: boolean;
  /**
   * この後、スタジオの所属者にだけ見せるライブ中か (#858 / ADR 0131 — `studio_live_since`)。
   * `live` と同時に真にはならない (作者が選んだ回は公開範囲で分かれ、自動の回は公開のライブが
   * 立っていれば立てない)。
   */
  readonly studioLive: boolean;
  /**
   * そのスタジオのライブが、コレクションの「作業中を見せ合う」で自動で立った回か (#859 —
   * `studio_live_auto`)。`studioLive` が偽なら false。
   */
  readonly studioAuto: boolean;
  /**
   * 作者として在席できる作品か (`canAttend` — 書き出し済み・凍結していない・消していない)。
   * できなければ、呼び出し側が作者の接続を閉じる (#691 / ADR 0108)。
   */
  readonly attendable: boolean;
  /**
   * 作者がこの作品でリアクションの受け付けをオンにしているか (#206 / ADR 0039)。
   * ライブ中かどうかとは別の値 (ライブをまたいで覚える設定)。行が無ければ false。
   */
  readonly liveReactions: boolean;
}

/**
 * ライブを選んでいる作者がいるかどうか (`wanted` — #691 / ADR 0108) に、ライブのフラグを
 * 合わせる。返すのは「この後、ライブ中か」・作者として在席できる作品か・リアクションの
 * 受け付けの設定。
 *
 * 受け付けの設定は**同じ 1 行の読み取りで一緒に引く** (#206)。Durable Object は
 * hibernate で覚えていた値を失うので、突き合わせのたび (作者が繋いだ・受け付けを
 * 切り替えた・alarm) にここで受け取り直す。読み取りは増えない。
 *
 * **tombstone (削除した作品) も読む** (`getSketch` と違って `deleted_at` で絞らない)。
 * 削除は配る版 (`current_revision`) とライブのフラグを外すので (`deleteSketch`)、
 * tombstone は出せない作品として扱われる。絞ってしまうと、万一 tombstone にフラグが
 * 残ったとき、それを下ろす手段が無くなる。
 *
 * 失敗は投げる。呼び出し側 (Durable Object) が次の起床でやり直す。
 */
export async function syncLiveSince(
  db: D1Database,
  sketchId: string,
  wanted: boolean,
  now: number,
  studioWanted = false,
  studioAuto = false
): Promise<LiveState> {
  const row = await db
    .prepare(
      `SELECT visibility, current_revision, gist_deleted_at, live_since,
              live_reactions, studio_live_since, studio_live_auto, owner_id,
              forked_from_sketch_id
         FROM sketches
        WHERE id = ?`
    )
    .bind(sketchId)
    .first<LiveSubjectRow>();

  const subject: (LiveSubject & StudioLiveSubject) | null =
    row === null
      ? null
      : {
          // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
          visibility: row.visibility as Visibility,
          currentRevision: row.current_revision,
          gistDeletedAt: row.gist_deleted_at,
          liveSince: row.live_since,
          studioLiveSince: row.studio_live_since ?? null,
          studioLiveAuto: row.studio_live_auto === 1,
        };
  const step = planLiveSince(subject, wanted);
  const liveReactions = row?.live_reactions === 1;
  const attendable = subject !== null && canAttend(subject);

  let live = step.live;
  if (step.write === "start") {
    // `updated_at` は動かさない。一覧の並びは「最後に手を入れた順」で、エディタを
    // 開いただけで順番が動くと、中身が変わっていない作品が上がってくる。
    const result = await db
      .prepare(
        `UPDATE sketches SET live_since = ?
          WHERE id = ? AND live_since IS NULL
            AND ${BROADCASTABLE_SQL}`
      )
      .bind(now, sketchId)
      .run();
    // 読んでから書くまでの間に出せなくなっていた。立っていないのでライブ中ではない。
    live = result.meta.changes > 0;
  } else if (step.write === "end") {
    await clearLiveSince(db, sketchId);
  }

  const studio = await syncStudioLiveSince(db, sketchId, row, subject, {
    explicit: studioWanted,
    auto: studioAuto,
    publicLive: live,
    now,
  });
  return {
    live,
    studioLive: studio.live,
    studioAuto: studio.auto,
    attendable,
    liveReactions,
  };
}

/**
 * スタジオのライブの旗を突き合わせる (#858 / #859 / ADR 0131)。
 *
 * **結び付き (ADR 0090 決定 2) を読むのは、立ちうるときだけ** — 作者がスタジオ向けのライブを
 * 選んでいて限定公開のとき (段階 1) か、作者が在席していて「この回はスタジオに見せない」を
 * 選んでおらず、公開のライブが立っていないとき (段階 2 の自動の回)。結び付きは作者本人を
 * 見る人として確かめる (作者に見える結び付きが無ければ、所属者の誰にも見えない)。誰に見せるかは
 * 閲覧者の入口が見る人ごとに確かめる。周期的な起床ごとに読み直すので、作者が除名された・
 * 作品をコレクションから外した・主催が設定を切った、で次の起床に下りる。
 */
async function syncStudioLiveSince(
  db: D1Database,
  sketchId: string,
  row: LiveSubjectRow | null,
  subject: StudioLiveSubject | null,
  wish: {
    readonly explicit: boolean;
    readonly auto: boolean;
    readonly publicLive: boolean;
    readonly now: number;
  }
): Promise<{ readonly live: boolean; readonly auto: boolean }> {
  const mayStand =
    subject !== null &&
    ((wish.explicit && canStudioBroadcast(subject)) ||
      (wish.auto && !wish.publicLive && canStudioShare(subject)));
  const tie =
    mayStand && row !== null && row.owner_id !== undefined && subject !== null
      ? await studioTieFor(
          db,
          {
            id: sketchId,
            ownerId: row.owner_id,
            visibility: subject.visibility,
            forkedFromSketchId: row.forked_from_sketch_id ?? null,
          },
          row.owner_id
        )
      : NO_STUDIO_TIE;
  const step = planStudioLiveSince(subject, {
    explicit: wish.explicit,
    auto: wish.auto,
    tie,
    publicLive: wish.publicLive,
  });
  // 読んでから書くまでの間に作品が変わりうるので、立てる文そのものにその回の条件を持たせる。
  const condition = step.auto ? STUDIO_SHAREABLE_SQL : STUDIO_BROADCASTABLE_SQL;
  if (step.write === "start") {
    const result = await db
      .prepare(
        `UPDATE sketches SET studio_live_since = ?, studio_live_auto = ?
          WHERE id = ? AND studio_live_since IS NULL
            AND ${condition}`
      )
      .bind(wish.now, step.auto ? 1 : 0, sketchId)
      .run();
    const live = result.meta.changes > 0;
    return { live, auto: live && step.auto };
  }
  if (step.write === "mode") {
    const result = await db
      .prepare(
        `UPDATE sketches SET studio_live_auto = ?
          WHERE id = ? AND studio_live_since IS NOT NULL
            AND ${condition}`
      )
      .bind(step.auto ? 1 : 0, sketchId)
      .run();
    // 条件から外れていた。次の突き合わせで下ろす (ここでは見せない側に倒す)。
    const live = result.meta.changes > 0;
    return { live, auto: live && step.auto };
  }
  if (step.write === "end") {
    await clearStudioLiveSince(db, sketchId);
  }
  return { live: step.live, auto: step.auto };
}

/**
 * リアクションの受け付けを書く (#206 / ADR 0039)。**持ち主の作品だけ**が書ける。
 *
 * 返すのは書いた後にライブにできる作品か (Durable Object へ知らせる要があるか)。持ち主で
 * ない・無い・tombstone なら null (呼び出し側は「無い」と同じ 404 にする)。
 *
 * `updated_at` は動かさない。一覧の並びは「最後に手を入れた順」で、受け付けを切り替え
 * ただけで順番が動くと、中身が変わっていない作品が上がってくる (`live_since` と同じ)。
 */
export async function setLiveReactions(
  db: D1Database,
  sketchId: string,
  ownerId: number,
  enabled: boolean
): Promise<{ readonly broadcastable: boolean } | null> {
  const row = await db
    .prepare(
      `UPDATE sketches SET live_reactions = ?
        WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
        RETURNING visibility, current_revision, gist_deleted_at`
    )
    .bind(enabled ? 1 : 0, sketchId, ownerId)
    .first<Omit<LiveSubjectRow, "live_since" | "live_reactions">>();
  if (row === null) return null;
  return {
    broadcastable: canBroadcast({
      visibility: row.visibility as Visibility,
      currentRevision: row.current_revision,
      gistDeletedAt: row.gist_deleted_at,
    }),
  };
}

/** ライブのフラグを下ろす。立っていなければ何も書かない。 */
export async function clearLiveSince(
  db: D1Database,
  sketchId: string
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches SET live_since = NULL
        WHERE id = ? AND live_since IS NOT NULL`
    )
    .bind(sketchId)
    .run();
}

/** スタジオのライブの旗を下ろす。立っていなければ何も書かない。 */
export async function clearStudioLiveSince(
  db: D1Database,
  sketchId: string
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches SET studio_live_since = NULL, studio_live_auto = 0
        WHERE id = ? AND studio_live_since IS NOT NULL`
    )
    .bind(sketchId)
    .run();
}

/**
 * フラグが立っている作品を、立ってから長いものから引く (Cron の取り残しの掃除)。
 *
 * **公開範囲で絞らない。** 掃除が回収したいのは、出せなくなったのに立っている行も含む
 * (本来そういう行は無いはずだが、無いことを確かめるのがこの掃除の役目)。部分インデックス
 * `sketches_live` (0021) に乗るので、読むのは立っている行だけ。スタジオのライブの旗
 * (`studio_live_since` — ADR 0131) も同じく部分インデックス `sketches_studio_live` (0054) から拾う。
 */
export async function listLiveSketchIds(
  db: D1Database,
  limit: number
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT id FROM (
         SELECT id, live_since AS since FROM sketches
          WHERE live_since IS NOT NULL
         UNION ALL
         SELECT id, studio_live_since FROM sketches
          WHERE studio_live_since IS NOT NULL
       )
        ORDER BY since
        LIMIT ?`
    )
    .bind(limit)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

/** 作者に見せる今の版 (編集の途中の版も含む)。無ければ null。 */
export async function currentRevisionOf(
  db: D1Database,
  sketchId: string
): Promise<string | null> {
  const row = await db
    .prepare("SELECT current_revision FROM sketches WHERE id = ?")
    .bind(sketchId)
    .first<{ current_revision: string | null }>();
  return row?.current_revision ?? null;
}
