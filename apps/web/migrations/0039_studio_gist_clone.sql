-- 主催がメンバーの作品の Gist をまとめてクローンできる設定 (#446 / ADR 0087)。
--
-- ADR 0065 で、閲覧者 (スタジオの主催も含む) には他人の Gist の場所を渡さないことにした。
-- その例外として、スタジオの設定で許したときだけ、主催に「コレクションに出された作品の
-- Gist を `git clone` するシェルスクリプト」を渡す。
--
-- studios.gist_clone: 設定。1 の間は参加の画面と作品を出す欄で「主催はこの作品の Gist
-- (全部の版) をまとめて取得できます」と告知し、主催 (共同主催を含む) がスクリプトを
-- 取得できる。既定は 0 (取得できない)。既存の行も 0 で、今と同じ挙動のまま。
--
-- studio_entries.gist_clone: 出した時点でスタジオの設定がオンだったか (= メンバーが告知を
-- 見た後に出したか)。スクリプトに入れるのはこれが 1 の行だけ。出すときの INSERT の同じ文の
-- 中でスタジオの今の設定から決める (`exposed` — 0029 — と同じ形)。出し直せば、そのときの
-- 設定で記録し直す。主催のピックは作者が告知を見ていないので、表の CHECK で 0 に縛る。
-- 既存の行は 0 (設定より前に出された作品は対象にしない)。
ALTER TABLE studios ADD COLUMN gist_clone INTEGER NOT NULL DEFAULT 0
  CHECK (gist_clone IN (0, 1));

ALTER TABLE studio_entries ADD COLUMN gist_clone INTEGER NOT NULL DEFAULT 0
  CHECK (gist_clone IN (0, 1) AND (gist_clone = 0 OR kind = 'entry'));
