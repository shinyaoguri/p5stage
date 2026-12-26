/**
 * 1 人が 1 日に使える量の上限 (#1283 / ADR 1283)。
 *
 * 件数の上限 (`creation.ts`) や素材の容量は「今持っている量」を縛る。作っては消す・上げては消すの
 * 繰り返しは、持っている量を増やさずに書き込みと保管 (消した実体は猶予の間 R2 に残る) を増やすので、
 * 1 日の合計をここで縛る。
 *
 * - **判定と記録は 1 つの文で行う。** 同時に来ても上限を超えて通さない (D1 は文ごとに直列に走る)
 * - **日の区切りは UTC の 0 時 (日本時間の 9 時)。** 普段の使い方では届かない値なので、境の前後で
 *   2 日分を続けて使えることは気にしない
 * - **数える側の不調では止めない。** 上限は備えで、作成・アップロードの正しさは別の所が守る
 *   (いいねの上限 — ADR 0033 の補足 — と同じ)
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 種類ごとの 1 日の上限。 */
export const DAILY_LIMITS = {
  /** 作品・派生・ステージ・スタジオ・コレクションを作る数の合計。 */
  create: 1_000,
  /** 素材・模型・サムネイル・動画を送るバイト数の合計。素材の容量 (250MB) の約 4 倍。 */
  upload: 1024 * 1024 * 1024,
} as const;

export type DailyUsageKind = keyof typeof DAILY_LIMITS;

/** `amount` を今日の分に足す。上限を超えるなら足さずに false。 */
export async function spendDaily(
  db: D1Database,
  userId: number,
  kind: DailyUsageKind,
  amount: number,
  now: number,
  limit: number = DAILY_LIMITS[kind]
): Promise<boolean> {
  if (amount > limit) return false;
  const day = Math.floor(now / DAY_MS);
  try {
    const result = await db
      .prepare(
        `INSERT INTO daily_usage (user_id, kind, day, amount)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id, kind) DO UPDATE SET
           amount = CASE WHEN day = excluded.day THEN amount ELSE 0 END + excluded.amount,
           day = excluded.day
         WHERE day <> excluded.day OR amount + excluded.amount <= ?5`
      )
      .bind(userId, kind, day, amount, limit)
      .run();
    return (result.meta.changes ?? 0) > 0;
  } catch (error) {
    console.error("daily-usage", error);
    return true;
  }
}
