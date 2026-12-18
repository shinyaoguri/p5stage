-- 同期の間ずっとツリーに残すファイル (#1020 / ADR 0153 の追記)。
--
-- 1MB 超で REST から中身を読めなかったファイルは、p5stage が中身を持たない。Gist へ後から push する
-- 経路では、そうしたファイルを中身を送らずに、Gist にある blob の SHA だけでツリーへ入れる。
-- 名前 → blob の SHA の JSON。同期を始めた (始め直した) 時点の Gist から決め、版ごとの控え
-- (`gist_outbox.extras`) にも写す。無ければ '{}'。
ALTER TABLE gist_sync_state ADD COLUMN kept TEXT NOT NULL DEFAULT '{}';
