/**
 * 差し替えの予定表 (`thumbnail_retirements`) の匙加減 (#800 / #891 / ADR 0134)。
 *
 * D1 も R2 も触らない純ロジックだけを置く (`thumbnail-gc-plan.ts` と同じ切り方)。回収の
 * 本体 (`thumbnail-retirements.ts`) は Cron からしか走らず、境界を実地で試すには差し替えて
 * 30 日待つしかないので、「期限の来た行をどう扱うか」をここに出して単体テストで固定する。
 *
 * 予定表に行を積むのは差し替えのときだけ (`setThumbnailRevision` / `setMotionThumbnail` と
 * 同じ batch、書けなかった受け取りは置いた 1 枚自身)。登録はめったに起きないので、保存の
 * 経路に書き込みは足さない (ADR 0036 の「保存の経路に足す書き込みは 0」を保つ)。
 */

import { formatMotionRef } from "@p5stage/shared";

import { parseMotionKey, parseThumbnailKey } from "./thumbnail";
import { thumbnailGraceMillis } from "./thumbnail-gc-plan";

/**
 * 外れた 1 枚を消してよくなる時刻 (エポックミリ秒)。猶予は ADR 0036 と同じ 30 日
 * (`THUMBNAIL_GC_GRACE_DAYS`)。`graceHours` は E2E が猶予を縮めるための設定
 * (`THUMBNAIL_GC_GRACE_HOURS`) で、本番には置かない。
 */
export function retirementDueAt(now: number, graceHours?: string): number {
  return now + thumbnailGraceMillis(graceHours);
}

/** 期限の来た 1 行と、その作品の今の状態 (同じクエリで読む)。 */
export interface DueRetirement {
  readonly key: string;
  readonly sketchId: string;
  /** 作品の今の 1 枚・公開中の 1 枚 (台帳の列の値そのまま)。作品が無ければ null。 */
  readonly sketch: {
    /** 削除した作品 (tombstone)。R2 は `purge.ts` が前置きごと消す。 */
    readonly deleted: boolean;
    readonly thumbnailRevision: string | null;
    readonly motionThumbnail: string | null;
    readonly publishedThumbnailRevision: string | null;
    readonly publishedMotionThumbnail: string | null;
  } | null;
}

/**
 * 1 行をどう扱うか。
 *
 * - `delete` … R2 から消し、消せたら行を消す
 * - `postpone` … まだ使われている (今の 1 枚か公開中の 1 枚)。期限を猶予の分だけ先へ送る
 * - `drop` … 行だけ消す。作品が消えた (R2 は `purge.ts` が消す) か、読めない行
 */
export type RetirementAction = "delete" | "postpone" | "drop";

/**
 * 期限の来た 1 行の扱いを決める。
 *
 * **消す直前に、作品の今の 1 枚・公開中の 1 枚と照合する。** 積んだ時点で外れた 1 枚でも、
 * 公開中の 1 枚 (`published_*` — 作者以外に見せる顔。#679 / ADR 0108) としてはまだ使われて
 * いることがある (区切りが付くまで顔は前の 1 枚のまま)。使われていれば消さずに送る。
 *
 * 読めないキー・別の作品のキーは R2 に触らず行だけ消す。積むのはこちらの文だけなので
 * 起きない見込みだが、何か分からないものは消さない (ADR 0036 と同じ作法)。
 */
export function planRetirement(row: DueRetirement): RetirementAction {
  if (row.sketch === null || row.sketch.deleted) return "drop";

  const still = parseThumbnailKey(row.key);
  if (still !== null) {
    if (still.sketchId !== row.sketchId) return "drop";
    const used = [
      row.sketch.thumbnailRevision,
      row.sketch.publishedThumbnailRevision,
    ];
    return used.includes(still.revision) ? "postpone" : "delete";
  }

  const motion = parseMotionKey(row.key);
  if (motion === null || motion.sketchId !== row.sketchId) return "drop";
  const file = formatMotionRef(motion.ref);
  const used = [
    row.sketch.motionThumbnail,
    row.sketch.publishedMotionThumbnail,
  ];
  return used.includes(file) ? "postpone" : "delete";
}

/** 期限の来た行を扱いごとに分ける。 */
export function planRetirements(rows: readonly DueRetirement[]): {
  readonly delete: readonly string[];
  readonly postpone: readonly string[];
  readonly drop: readonly string[];
} {
  const plan = {
    delete: [] as string[],
    postpone: [] as string[],
    drop: [] as string[],
  };
  for (const row of rows) plan[planRetirement(row)].push(row.key);
  return plan;
}
