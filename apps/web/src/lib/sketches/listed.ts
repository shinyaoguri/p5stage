/**
 * 一覧に並べる作品の条件 (#225)。
 *
 * **公開・書き出し済み・凍結していない・tombstone でない** の 4 つ。限定公開の作品は
 * URL の推測困難性だけが防御なので (ADR 0011)、一覧・検索・件数のどこからも存在を
 * 漏らさない。未保存 (`current_revision IS NULL`) は開いても中身が出ず、凍結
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
 * 単体テスト: `test/listed-sketches.test.ts` (一覧ごとに、出ない種が出ないことを固定する)。
 */

/** 一覧に並べる作品 (`s` は sketches の別名)。 */
export const LISTED_SKETCH = `s.visibility = 'public'
          AND s.current_revision IS NOT NULL
          AND s.gist_deleted_at IS NULL
          AND s.deleted_at IS NULL`;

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
          AND s.current_revision IS NOT NULL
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
