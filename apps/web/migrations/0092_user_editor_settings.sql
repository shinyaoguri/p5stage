-- エディタの設定をアカウントで揃える (#1571 / ADR 1571)。
--
-- 既定から変えた項目だけを、項目名から値への JSON で持つ。まだ一度も揃えていなければ NULL。
-- 値の意味は画面の側 (`scripts/settings/`) が決め、読むときに検証する。
ALTER TABLE users ADD COLUMN editor_settings TEXT;
