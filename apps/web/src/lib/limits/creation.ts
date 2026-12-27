/**
 * 1 人が持てる作品・ステージ・マッピング・スタジオ・コレクションと、1 つのスタジオに置けるコレクションの数の上限
 * (#1283 / ADR 1283)。
 *
 * D1 は 1 つのデータベースに 10GB までしか入らず、全員で分け合う。普段の使い方では届かない値に
 * 置き、作る文 (`INSERT … SELECT … WHERE 数 < 上限`) の中で確かめる。同時に来ても超えない。
 */

export const CREATION_LIMITS = {
  /** 1 人の作品 (派生を含む。消した作品は数えない)。 */
  sketch: 5_000,
  /** 1 人のステージ。1 件が 256KB まであるので、ほかより少なくする。 */
  stage: 200,
  /** 1 人の Cast のマッピング。大きさの上限はステージと同じ。 */
  mapping: 200,
  /** 1 人が作ったスタジオ (消したものは数えない)。 */
  studio: 100,
  /** 1 つのスタジオのコレクション。 */
  collection: 100,
  /** 1 人のコレクション (#1526)。 */
  userCollection: 200,
} as const;

export type CreationKind = keyof typeof CREATION_LIMITS;

const NAMES: Readonly<Record<CreationKind, string>> = {
  sketch: "1 人が持てる作品",
  stage: "1 人が持てるステージ",
  mapping: "1 人が持てるマッピング",
  studio: "1 人が作れるスタジオ",
  collection: "1 つのスタジオに置けるコレクション",
  userCollection: "1 人が持てるコレクション",
};

/** 今ある数を数える文。`?` は 1 つ (コレクションはスタジオの ID、ほかは利用者 ID)。 */
export const CREATION_COUNTS: Readonly<Record<CreationKind, string>> = {
  sketch:
    "(SELECT COUNT(*) FROM sketches WHERE owner_id = ? AND deleted_at IS NULL)",
  stage: "(SELECT COUNT(*) FROM stages WHERE owner_id = ?)",
  mapping: "(SELECT COUNT(*) FROM cast_mappings WHERE owner_id = ?)",
  studio:
    "(SELECT COUNT(*) FROM studios WHERE owner_id = ? AND deleted_at IS NULL)",
  collection: "(SELECT COUNT(*) FROM studio_collections WHERE studio_id = ?)",
  userCollection: "(SELECT COUNT(*) FROM user_collections WHERE owner_id = ?)",
};

/** 数の上限に達していて作れなかった。 */
export class CreationLimitError extends Error {
  constructor(readonly kind: CreationKind) {
    super(
      `${NAMES[kind]}の数の上限 (${CREATION_LIMITS[kind].toLocaleString("en-US")}) に達しました`
    );
    this.name = "CreationLimitError";
  }
}

/** 上限に達していれば投げる。続く処理をやり直せないとき、先に確かめるのに使う。 */
export async function assertCreatable(
  db: D1Database,
  kind: CreationKind,
  owner: number | string
): Promise<void> {
  const row = await db
    .prepare(`SELECT ${CREATION_COUNTS[kind]} AS n`)
    .bind(owner)
    .first<{ readonly n: number }>();
  if (Number(row?.n ?? 0) >= CREATION_LIMITS[kind]) {
    throw new CreationLimitError(kind);
  }
}
