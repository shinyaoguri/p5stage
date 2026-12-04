-- 人気順のスコア (#201 / ADR 0033 の決定 5)。
--
-- いいね数と閲覧数を経過時間で減衰させた値。**日次の Cron がまとめて書く**
-- (`lib/sketches/trending-store.ts`)。要求のたびには計算しないので、一覧のエッジ
-- キャッシュと食い合わない。式と係数は ADR 0033 の決定 5 の補足にある。
--
-- 作品の型 (`Sketch`) と列の並び (`SKETCH_COLUMNS`) には足さない。スコアは
-- いいね数・作成時刻と合わせると閲覧数を逆算できる値で、閲覧数は作者にしか見せない
-- (決定 6)。並べる問い合わせの `ORDER BY` にだけ使い、HTML や API の応答に出さない。
--
-- 一覧に出ない作品 (限定公開・未保存・凍結・削除済み) は Cron が 0 にする。
-- 新しく公開された作品は、次の Cron までは 0 のまま (= 人気順の末尾) に並ぶ。
ALTER TABLE sketches ADD COLUMN trending_score REAL NOT NULL DEFAULT 0;

-- 人気順に引く。新着の `sketches_public` (0002) と同じく、限定公開を混ぜないよう
-- visibility を先頭に置く。残りの選定条件 (書き出し済み・凍結していない) は索引に
-- 入れず、引いた行に当てる (新着と同じ)。
--
-- **同点の並びの鍵 (`id DESC`) まで索引に入れる。** スコアは多くの作品で同点になる
-- (いいねも閲覧も無い作品はどれも 0)。索引が `(visibility, trending_score DESC)` で
-- 止まっていると、同点の塊の中を id で並べ直すために、ページを引くたびに塊全体を
-- 読んで並べることになる。
CREATE INDEX sketches_trending
  ON sketches (visibility, trending_score DESC, id DESC);
