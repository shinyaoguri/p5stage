/**
 * 次の回のための複製 (#272)。D1 にも DOM にも触らない純関数。
 *
 * 毎学期の授業や定期開催のワークショップ・勉強会で、前の回のスタジオの**形**だけを
 * コピーして新しいスタジオを作る。コピーするのはコレクション (タイトル・説明・並び・
 * 準備中・主催だけ・締切) と設定、主催が並べた教材 (ピック — #1430) で、メンバーと
 * メンバーの作品は持ち越さない (ストアの `duplicateStudio`)。
 *
 * 締切は、元のスタジオを作ってから今までの経過を**週単位に丸めた**幅だけ後ろへずらす。
 * 週の回数で開く集まりで、曜日と時刻がそのまま揃うように。ずれが合わなければ、
 * 複製した後にコレクションごとに主催が直す。
 */

import { DEADLINE_MAX } from "./input";
import type { StudioCollection } from "./studio";

/** 1 週間 (ms)。 */
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 締切をずらす幅。元のスタジオを作ってから今までの経過を、近い方の週に丸める。
 * 時計のずれで今が作った時刻より前でも、前へはずらさない。
 */
export function duplicateOffset(sourceCreatedAt: number, now: number): number {
  const weeks = Math.round((now - sourceCreatedAt) / WEEK_MS);
  return Math.max(0, weeks) * WEEK_MS;
}

/** 締切を `offset` だけずらす。締切なしは締切なしのまま、上限を超えれば上限で止める。 */
export function shiftDeadline(
  deadlineAt: number | null,
  offset: number
): number | null {
  if (deadlineAt === null) return null;
  return Math.min(deadlineAt + offset, DEADLINE_MAX);
}

/** 複製するコレクション 1 つぶんの値。自分の ID・作品・時刻は持たない。 */
export interface DuplicatedCollection {
  /** 元のコレクション。主催のピックをここから写す (#1430)。 */
  readonly sourceId: string;
  readonly title: string;
  readonly description: string;
  readonly position: number;
  readonly deadlineAt: number | null;
  readonly draft: boolean;
  /** 主催だけが見るか (#273)。複製では形の一部として写す。 */
  readonly hostsOnly: boolean;
  /** 雛形 (#276)。お題と起点のコードは 1 組なので、複製でも写す。 */
  readonly templateSketchId: string | null;
  /** 受付の開始 (#530)。締切と同じ幅でずらす。 */
  readonly opensAt: number | null;
  /** 締切で受付を止めるか (#530)。設定の一部として写す。 */
  readonly closeAtDeadline: boolean;
  /** 1 人が出せる作品の数の上限 (#531)。設定の一部として写す。 */
  readonly entryLimit: number | null;
  /** 公開作品だけを受け付けるか (#532)。設定の一部として写す。 */
  readonly publicOnly: boolean;
  /** 作業中を見せ合うか (#859)。設定の一部として写す。 */
  readonly shareWork: boolean;
  /** 指定したステージ (#1432)。設定の一部として写す。 */
  readonly stageId: string | null;
  /** 順に見せるときの既定の間隔 (#1435)。設定の一部として写す。 */
  readonly playSeconds: number | null;
}

/**
 * コレクションのコピーを並び順で返す。位置は 0 から詰め直す (消した回の隙間は持ち越さない)。
 */
export function duplicateCollections(
  collections: readonly StudioCollection[],
  offset: number
): DuplicatedCollection[] {
  return [...collections]
    .sort((a, b) => a.position - b.position)
    .map((collection, position) => ({
      sourceId: collection.id,
      title: collection.title,
      description: collection.description,
      position,
      deadlineAt: shiftDeadline(collection.deadlineAt, offset),
      draft: collection.draft,
      hostsOnly: collection.hostsOnly,
      templateSketchId: collection.templateSketchId,
      // 開始と締切を同じ幅でずらすので、開始が締切より前という約束は保たれる
      // (崩れるのは締切が上限 = 9999 年末で止まるときだけで、扱わない)。
      opensAt: shiftDeadline(collection.opensAt, offset),
      closeAtDeadline: collection.closeAtDeadline,
      entryLimit: collection.entryLimit,
      publicOnly: collection.publicOnly,
      shareWork: collection.shareWork,
      stageId: collection.stageId,
      playSeconds: collection.playSeconds,
    }));
}
