-- 複数の版をまとめて受け取り、R2 に 1 つの組として置く (#913 / ADR 0913)。
--
-- `pack` は、その版の中身が入っている組の名前 (組の最後の版の SHA)。NULL なら今までどおり、版ごとの
-- オブジェクト (`gists/<gist_id>/<revision>.json`) にある。組の仲間は、最後の版の行を主キーで引けば
-- たどれるので索引は足さない (保存の書き込みを増やさない)。
ALTER TABLE gist_revisions ADD COLUMN pack TEXT;

-- 作者の端末で実行した時刻 (Unix ミリ秒)。履歴に見せるためだけに使い、並びと公開の境は今までどおり
-- `created_at` (p5stage がコピーを持った時刻) で決める。分からなければ NULL。
ALTER TABLE gist_revisions ADD COLUMN ran_at INTEGER;

-- 1 回の保存で受け取った版の数。上限は版の数で数え、行は 1 回に 1 行だけ書く。前の版の本体は列を
-- 挙げずに書くので、既定値が付く。
ALTER TABLE gist_save_slots ADD COLUMN versions INTEGER NOT NULL DEFAULT 1;
