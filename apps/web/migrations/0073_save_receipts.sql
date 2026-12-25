-- 保存の送り直しを見分ける ID と、保存の上限の経路ごとの数え方 (#1228 / ADR 1228)。
--
-- `save_id` は、エディタが保存ごとに付ける ID。受け取った版の行にだけ書く。応答だけを失った保存が
-- もう一度来たら、この ID で受け取り済みと分かる。引くのは編集元が食い違ったときだけで、主キーの
-- 先頭 (`gist_id`) の範囲を見れば足りるので索引は足さない。前の版の画面の保存と、エディタの外で
-- できた版では NULL。
ALTER TABLE gist_revisions ADD COLUMN save_id TEXT;

-- 保存をどちらの経路で受けたか。`patch` (GitHub へ直接書く) と `push` (Gist へ後から送る) で上限が違う。
-- 前の版の本体は列を挙げずに書くので、既定値が付く。
ALTER TABLE gist_save_slots ADD COLUMN route TEXT NOT NULL DEFAULT 'patch';
