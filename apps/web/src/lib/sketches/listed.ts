/**
 * 一覧に並べる作品の条件 (#225)。
 *
 * **公開・書き出し済み・凍結していない・tombstone でない** の 4 つ。限定公開の作品は
 * URL の推測困難性だけが防御なので (ADR 0011)、一覧・検索・件数のどこからも存在を
 * 漏らさない。未保存は開いても中身が出ず、凍結
 * (`gist_deleted_at` — ADR 0026) した作品は探す対象にしない。
 *
 * 一覧の問い合わせはどれもここの断片を `WHERE` に差し込む。条件を手で書き並べると、
 * 1 か所の書き落としが E2E の種に当たらない限り気付けないため。差し込む先の文では、
 * sketches に **`s` の別名**を付ける。
 *
 * tombstone (`deleted_at`) も明示で外す。凍結していない作品も消せる (`deleteSketch`、
 * ADR 0060) ので、凍結の条件では tombstone を外せない (tombstone は誰にも見えない
 * 行 — migrations/0015)。`sketches_unpurged` は `deleted_at IS NOT NULL` の部分索引なので、
 * この条件で計画が寄ることはない。
 *
 * 「書き出し済み」は**作品の顔がある** (`published_revision IS NOT NULL` — #679 /
 * ADR 0108)。最初の編集の回の途中 (保存はしたが区切りがまだ) の作品は、作者以外には
 * まだ中身が無いので並べない。区切りが付けば載る。**ただしライブ中は載せる** — ライブは
 * 作業中を見せると作者が選んだ状態で、カードも作品ページも作者の最新を出す
 * (`viewerFaceOf`)。`live_since` は公開・書き出し済み・凍結していない作品にしか立たない。
 *
 * 中身が雛形・派生元のままの作品 (#450 / ADR 0084) も外す。作品は消さず、本人と URL からは
 * 見える (限定公開と同じ)。**判定は、カードに出す版のもの** (`heldFromListing` — #704)。
 * ライブの棚も同じ条件で外す (ライブで書いた中身を一度保存すれば載る)。
 *
 * 運営の処分 (`moderation_hold` — #451 / ADR 0085) の付いた作品も外す。通報がたまって
 * 仮に外している作品と、運営が外すと決めた作品。これも作品は消さない。
 *
 * 単体テスト: `test/listed-sketches.test.ts` (一覧ごとに、出ない種が出ないことを固定する)。
 */

/**
 * 作者以外に見せている版が、一覧に載らない理由 (無ければ NULL)。sketches の別名は `alias`。
 *
 * カードに出す版の選び方 (`viewerFaceOf`) と揃える。ライブ中は作者の最新の判定
 * (`listing_hold`)、それ以外は作品の顔の判定 (`published_listing_hold` — #704)。最新の判定を
 * いつも見ると、編集の回の途中の保存で、雛形のままの顔が一覧に載る (逆に、載っている顔が
 * 消える)。
 */
export function heldFromListing(alias: string): string {
  return `CASE WHEN ${alias}.live_since IS NOT NULL
                    THEN ${alias}.listing_hold
                    ELSE ${alias}.published_listing_hold END`;
}

/**
 * 一覧に並べる作品の条件を、sketches の別名 `alias` で作る。
 *
 * 一覧の問い合わせは `LISTED_SKETCH` (別名 `s`) を使う。別名を変えたいのは、同じ表を
 * 副問い合わせでもう一度引く断片 (`LATEST_PER_AUTHOR_WINDOW`) だけ。
 */
export function listedSketch(alias: string): string {
  return `${openPublicSketch(alias)}
          AND ${heldFromListing(alias)} IS NULL`;
}

/**
 * 誰でも開ける公開作品の条件を、sketches の別名 `alias` で作る (#493)。
 *
 * 一覧の条件 (`listedSketch`) から「雛形・派生元のまま」(`listing_hold`) だけを除いたもの。
 * 一覧に並べるかではなく、**作者が自分で指し示したとき、誰が開いても中身が出るか**を問う所が
 * 使う (プロフィールの見出しの作品 — `lib/users/headline.ts`)。雛形のままの作品も、作者が
 * 選んだのなら出す。限定公開・凍結・tombstone・運営の処分は一覧と同じく外す。
 */
export function openPublicSketch(alias: string): string {
  return `${alias}.visibility = 'public'
          AND (${alias}.published_revision IS NOT NULL
               OR (${alias}.live_since IS NOT NULL
                   AND ${alias}.current_revision IS NOT NULL))
          AND ${alias}.gist_deleted_at IS NULL
          AND ${alias}.deleted_at IS NULL
          AND ${alias}.moderation_hold IS NULL`;
}

/** 一覧に並べる作品 (`s` は sketches の別名)。 */
export const LISTED_SKETCH = listedSketch("s");

/**
 * 新着の間引きの区切りの幅 (ミリ秒)。#449 / ADR 0068。
 *
 * 規模に応じて変える。広げるほど 1 人が新着に出られる回数が減る。
 */
export const LATEST_WINDOW_MS = 60 * 60 * 1000;

/**
 * 新着で、作者ごとに区切り 1 つにつき最新の 1 件だけを残す (#449 / ADR 0068)。
 *
 * `updated_at` を `LATEST_WINDOW_MS` の区切り (UTC の時刻の境目) で切り、同じ作者・同じ
 * 区切りに**もっと新しい一覧に載る作品**があれば外す。同じ時刻なら ID の大きい方を残す
 * (新着の並び `updated_at DESC, id DESC` の先頭を残すのと同じ)。新着は保存のたびに上へ
 * 来るので、新しく作る連投だけでなく、手持ちの作品を次々に保存しても 1 人で埋まらない。
 *
 * 副問い合わせは「同じ区切りの末尾より前」だけを見る。区切りの先頭の側は、`s` より新しい
 * ことで足りる (`s` より新しければ `s` の区切りの先頭より後)。
 *
 * 行ごとに決まる条件なので、キーセット方式のページ送り (`page-cursor.ts`) がそのまま使え、
 * 誰に対しても同じ結果になる (共有キャッシュの前提を崩さない)。副問い合わせは
 * `sketches_owner (owner_id, updated_at DESC)` の索引に乗る。条件に単項の `+` を付けて
 * `sketches_public` を選ばせない — 統計の無い SQLite は、表に列が 1 つ増えただけで
 * そちらへ乗り換え、区切りの公開作品を行ごとに全部読んだ (#1386)。
 *
 * 限定公開・凍結・削除した作品は、ほかの作品を隠さない (副問い合わせも一覧の条件で絞る)。
 * 作者ページ・タグ・検索には使わない — 間引くのは「今」を見せる新着だけ。
 *
 * `LISTED_SKETCH` と並べて `WHERE` に差し込む。sketches の別名は `s`。
 */
export const LATEST_PER_AUTHOR_WINDOW = `NOT EXISTS (
            SELECT 1
              FROM sketches t
             WHERE t.owner_id = s.owner_id
               AND t.updated_at >= s.updated_at
               AND t.updated_at < (s.updated_at / ${String(LATEST_WINDOW_MS)} + 1) * ${String(LATEST_WINDOW_MS)}
               AND (t.updated_at > s.updated_at
                    OR (t.updated_at = s.updated_at AND t.id > s.id))
               AND +${listedSketch("t")}
          )`;

/**
 * 同じ条件で、`visibility` を索引に使わせない形 (単項の `+`)。
 *
 * ほかの索引 (例: `sketches_live`) で引きたい問い合わせ用。素の等号だと、統計の無い
 * SQLite は `sketches_public` (visibility, updated_at) を選んで公開作品を全件読む
 * (`listLiveSketches` のコメント)。
 */
export const LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX = `+${LISTED_SKETCH}`;

/**
 * 凍結した作品も含める形 (#224)。**いいねした作品の一覧 (`/likes`) だけが使う。**
 *
 * ほかの一覧が凍結を外すのは「新しく探す対象にしない」ためで、本人がいいねした作品の
 * 一覧には当てはまらない。いいねは凍結した作品でも外せる (#213) ので、一覧から辿って
 * 外せるようにする。カードには凍結の目印を付ける (`card.ts` の `frozen`)。
 *
 * 限定公開・未保存・tombstone は、ほかの一覧と同じく外す。
 */
export const LISTED_SKETCH_INCLUDING_FROZEN = `s.visibility = 'public'
          AND s.published_revision IS NOT NULL
          AND s.deleted_at IS NULL`;

/**
 * 本人にだけ見せる、自分の限定公開の作品 (#426)。**`/@<login>/unlisted` だけが使う。**
 *
 * ほかの断片と逆向きで、`visibility = 'unlisted'` を条件にする。このページは本人にしか
 * 返さず `private, no-store` で配るので、限定公開の ID が共有キャッシュに載らない。
 * 凍結した作品は印を付けて出す (いいねの一覧と同じ — 本人が辿れなくなる方が困る)。
 * 未保存 (開いても中身が出ない) と tombstone は外す。
 */
export const OWN_UNLISTED_SKETCH = `s.visibility = 'unlisted'
          AND s.current_revision IS NOT NULL
          AND s.deleted_at IS NULL`;
