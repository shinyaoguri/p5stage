-- 古い版のサムネイルの回収を、置き換えのあった作品だけ見る形にする (#800 / ADR 0134)。
--
-- 回収 (`thumbnail-gc.ts`) は作品を ID の順に 1 日 50 件ずつ一巡していたので、作品が
-- 12,000 件あれば一巡に 240 日かかり、回収を済ませた作品も毎回一覧していた。
--
-- thumbnail_superseded_at: まだ回収していないサムネイルの置き換えのうち、いちばん早いものの
--   時刻 (ミリ秒) 以下の値。この値が猶予 (30 日) を過ぎた作品だけを、値の古い順に見に行く。
--   NULL は待っているものが無い (次に置き換えがあるまで見に行かない)。
--   - サムネイルを記す文 (`setThumbnailRevision` / `setMotionThumbnail`) が、空なら今の時刻を
--     入れる。書けなかったとき (版が進んでいた・凍結) も、R2 には置いたので入れる
--   - 区切り (`sealAssignments`) が作品の顔の 1 枚を動かすなら 0 を入れる。守っていた顔の
--     1 枚がいつ置き換わったかは R2 にしか無く、すぐ消せることがある
--   - 回収が見終えたら、猶予の内に残った版のいちばん早い置き換えの時刻 (無ければ NULL) を書く
--   - 作品の削除が NULL に戻す (`purge.ts` が前置きごと消す)
--   消すかどうかは今までどおり R2 の時刻で決める。この列は見に行く時期だけを決める。
ALTER TABLE sketches ADD COLUMN thumbnail_superseded_at INTEGER;

-- 回収が引く順 (印の古い順、同じ印の中は ID の順)。印の無い作品は載せない。
CREATE INDEX idx_sketches_thumbnail_superseded
  ON sketches (thumbnail_superseded_at, id)
  WHERE thumbnail_superseded_at IS NOT NULL;

-- 今サムネイルを持つ作品は、いつ置き換えがあったか分からないので、1 度ずつ見に行く。
-- 0 はどの猶予より前なので、移行の後の最初の起動から ID の順に並ぶ (1 起動 500 件)。
UPDATE sketches SET thumbnail_superseded_at = 0
 WHERE deleted_at IS NULL
   AND (thumbnail_revision IS NOT NULL OR motion_thumbnail IS NOT NULL);

-- ID の順の一巡の続きの位置。もう読まない。
DELETE FROM gc_state WHERE key = 'thumbnail_gc_cursor';
