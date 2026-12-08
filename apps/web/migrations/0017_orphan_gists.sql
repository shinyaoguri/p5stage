-- どの作品からも引けなくなった Gist のコピーの回収 (#169 / ADR 0027)。
--
-- 切り離し (detach — ADR 0012、0026 で廃止) は `sketches.gist_id` を落とすだけで、
-- コピーの台帳 (`gist_revisions` / `blob_refs`) と R2 の `gists/<gistId>/` ・
-- `thumbs/<gistId>/` を残した。どの作品の `gist_id` にも無い Gist のコピーは、
-- 作品ページ・`?rev=`・エディタのどこからも配られない。
--
-- 回収はアセットと同じ 2 相 (ADR 0015)。孤児と**気付いた**時刻をここに記し、
-- 猶予 (`ASSET_GC_GRACE_HOURS`) を過ぎてから消す。
--
-- - 猶予の間は消さずに数えるだけなので、本番で**消す前に規模が見える**
--   (Cron のログ `orphan-gist-gc {...}` の `marked`)
-- - 猶予の間に同じ Gist が取り込み直されたら (adopt)、行を落とす (復活)。コピーと
--   履歴はそのまま新しい作品のものになる
--
-- 行があるのは回収待ちの Gist だけ。消し終えたら行も落とす。
CREATE TABLE orphan_gists (
  gist_id TEXT PRIMARY KEY,
  orphaned_at INTEGER NOT NULL
) STRICT;

-- 猶予を過ぎたものを古い順に引く。
CREATE INDEX orphan_gists_by_time ON orphan_gists (orphaned_at);
