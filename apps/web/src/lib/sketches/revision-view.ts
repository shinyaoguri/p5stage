/**
 * 作品ページが `?rev=` をどう扱うかの判断 (Phase 4-1 / ADR 0016)。
 *
 * D1 にも R2 にも GitHub にも触らない純ロジック。`delivery-plan.ts` と同じ考えで、
 * **どの版を出すか**の判断を取得の都合から切り離して読めるようにしてある。
 */

import type { Sketch } from "./sketch";

/** 作品ページに並べる履歴の件数。 */
export const REVISION_LIST_LIMIT = 20;

/**
 * p5stage が版のコピーを持つ範囲のうち、いつまでも持つ分 (作品ごとに新しい方から N 版 —
 * ADR 0109 決定 2)。
 */
export const REVISION_RETENTION = 100;

/**
 * 直近の編集は、N 版を超えていてもこの時間だけ持つ (#914 / ADR 0914)。授業の直後に、書き始めた
 * 所まで GitHub へ行かずにたどれるようにする。
 */
export const RECENT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * 直近の編集で持つ、作品ごとの上限。作者 1 人が 1 時間に保存できる数 (ADR 0148 の追記) と同じで、
 * 5 秒おきに 90 分実行した分 (1,080 版) が入る。
 */
export const RECENT_RETENTION_LIMIT = 1200;

/**
 * 並びの先頭から続けて持っている範囲 (窓)。新しい方から N 版と、24 時間以内に載った版のうち
 * 新しい方から `RECENT_RETENTION_LIMIT` 版まで。
 *
 * 古い版の一覧 (#701) は窓までを台帳から、その先を作者の Gist から並べる。窓の外のコピーを
 * 片付ける Cron (#700) も同じ範囲を使う。**どちらも先頭からの続きで、時刻が進むと縮むだけ**
 * なので、一覧が窓に入れた版は、それまでの片付けで消えていない。
 */
export function recentSince(now: number): number {
  return now - RECENT_RETENTION_MS;
}

/** 古い版の一覧 (`/api/sketches/:id/revisions`) が 1 回に返す件数の上限。 */
export const OLDER_REVISIONS_PAGE_LIMIT = 100;

/**
 * リビジョン SHA の形。
 *
 * GitHub の Gist が返すのは 16 進 40 桁だが、ここは**存在の確認ではなく足切り**で、
 * 実際にその版があるかは台帳が答える (`findRevision`)。桁を決め打ちにすると
 * Git のハッシュが SHA-256 に移った日に開けなくなるので、形だけを見る。
 */
const REVISION_PATTERN = /^[0-9a-f]{7,64}$/;

export function isRevisionSha(value: string): boolean {
  return REVISION_PATTERN.test(value);
}

/** 作品ページが出すもの。 */
export type RevisionView =
  /** 今配信している版 (`?rev=` 無し)。 */
  | { readonly kind: "current" }
  /** 今の版を指す `?rev=` が付いていた。クエリの無い正規 URL へ寄せる。 */
  | { readonly kind: "canonical" }
  /**
   * 過去の版。台帳にあれば台帳と R2 だけで解決し、台帳に無い (N より古い) 版は
   * Gist の一覧に載っているものだけを作者の Gist から取る (#701 / ADR 0109 決定 3)。
   *
   * `gistId` を持たせるのは、この道に来た時点で作品に Gist が付いていることが
   * 決まっているため (呼び出し側で null を外す作業が要らなくなる)。
   */
  | {
      readonly kind: "past";
      readonly revision: string;
      readonly gistId: string;
    }
  /** 形が違う・そもそも履歴を持てない状態。作品ページと同じ 404 に揃える。 */
  | { readonly kind: "unknown" };

/**
 * `?rev=` の値から、どの版を出すかを決める。
 *
 * **履歴を持てない状態では過去の版も出さない。** Gist が一度も付いていない (未保存)
 * とき — 過去に切り離された作品も、今は Gist が付いていないのでここに入る — と、
 * 作者が GitHub 側で Gist を消して凍結した (tombstone) ときの 2 つ。
 *
 * 凍結した作品は最後の版だけを見せる (ADR 0109 決定 5 — ADR 0026 決定 4 を一部覆した)。
 * Gist が無いので N より古い版は取れず、p5stage が持つ版だけを並べると「途中から始まる
 * 履歴」になって紛らわしい。持っている版のコピーも、止めた版を残して Cron が片付ける (#700)。
 * スタジオの差分は止めた版を台帳から読むので、ここを通らない。
 */
export function planRevisionView(
  sketch: Sketch,
  revParam: string | null
): RevisionView {
  if (revParam === null) return { kind: "current" };

  if (sketch.gistId === null) return { kind: "unknown" };
  if (!isRevisionSha(revParam)) return { kind: "unknown" };

  // 同じ中身に 2 つの URL を持たせない (キャッシュも検索結果も割れる)。
  // 凍結した作品でも今の版を指す `?rev=` は正規 URL へ寄せる (貼られたリンクを切らない)。
  if (revParam === sketch.currentRevision) return { kind: "canonical" };

  const gistId = listableGistId(sketch);
  if (gistId === null) return { kind: "unknown" };
  return { kind: "past", revision: revParam, gistId };
}

/**
 * 履歴を引く Gist。引けない状態なら null。
 *
 * 引かない条件は `planRevisionView` が `unknown` を返す条件と同じ。**開けない版を
 * 並べない**ことが履歴の約束 (ADR 0016) なので、判断を 1 か所に寄せておく。
 */
export function listableGistId(sketch: Sketch): string | null {
  if (sketch.gistDeletedAt !== null) return null;
  return sketch.gistId;
}
