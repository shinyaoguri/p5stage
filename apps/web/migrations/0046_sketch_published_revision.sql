-- 編集の回に区切りが付いてから作者以外に見せる (#679 / ADR 0108 決定 1)。
--
-- `current_revision` は今までどおり「作者の最新」(保存のたびに進む)。作者以外に見せる
-- 「顔」を別の列に持ち、区切り (`lib/sketches/seal.ts` の `sealEdit`) でだけ進める。
--
-- published_revision: 作者以外に見せる版 (最後に区切りが付いた版)。作品ページの既定の版・
--   一覧に載せる条件・カードのホバー再生が見る。NULL なら作者以外にはまだ中身が無い。
-- sealed_through: この時刻 (ミリ秒) までに台帳 (`gist_revisions.created_at`) へ載った版は
--   作者以外に見せる。区切りは時計ではなく、そのとき区切った版の `created_at` を写す
--   (保存の Worker と区切りの Durable Object の時計のずれを持ち込まない)。
-- published_thumbnail_revision / published_thumbnail_layout / published_motion_thumbnail:
--   カードに出すサムネイル。`thumbnail_revision` などは作者の最新の版のもので、編集中の
--   保存で進む。区切りでコピーし、区切りの後に届いた顔の版のサムネイルは書くときに一緒に進める。
--
-- 既存の行は、今ある版をすべて区切り済みとして扱う (#679 の仮定)。区切りの時刻は台帳の
-- いちばん新しい版の時刻。台帳に行が無い作品 (版のバックフィル前のもの) は今の時刻にする。
ALTER TABLE sketches ADD COLUMN published_revision TEXT;
ALTER TABLE sketches ADD COLUMN sealed_through INTEGER;
ALTER TABLE sketches ADD COLUMN published_thumbnail_revision TEXT;
ALTER TABLE sketches ADD COLUMN published_thumbnail_layout TEXT;
ALTER TABLE sketches ADD COLUMN published_motion_thumbnail TEXT;

UPDATE sketches
   SET published_revision = current_revision,
       sealed_through = COALESCE(
         (SELECT MAX(r.created_at) FROM gist_revisions r
           WHERE r.gist_id = sketches.gist_id),
         CAST(unixepoch() AS INTEGER) * 1000
       ),
       published_thumbnail_revision = thumbnail_revision,
       published_thumbnail_layout = thumbnail_layout,
       published_motion_thumbnail = motion_thumbnail
 WHERE current_revision IS NOT NULL;

-- 区切りの網 (日次 Cron — `sealIdleEdits`) が「区切っていない版がある作品」を引く。
-- 編集中の作品は少ないので、食い違う行だけの部分索引にする。
CREATE INDEX sketches_unsealed ON sketches (id)
  WHERE current_revision IS NOT NULL
    AND published_revision IS NOT current_revision;
