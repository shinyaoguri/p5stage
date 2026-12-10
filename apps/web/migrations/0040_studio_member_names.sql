-- スタジオの中だけで使う名前 (#538 / ADR 0082)。
--
-- display_name: メンバーが名乗った名前。所属の行に持つので、外されれば (行が消えて) 名前も
-- 消える。名乗るのは本人だけで、無ければ NULL (未設定)。プレーンテキスト・NFC・40 文字まで
-- (`lib/studios/input.ts` の `parseMemberName`)。見せるのはそのスタジオの所属者だけで、
-- スタジオの外 (作品ページ・プロフィール・一覧・API) には出さない。
-- スタジオを論理削除したら全員分を NULL に戻す (`deleteStudio`)。
ALTER TABLE studio_members ADD COLUMN display_name TEXT;

-- name_hint: 主催が示す名前の入力例 (例: 「学籍番号 氏名」)。名乗る欄の見本に出すだけで、
-- 形式を強制しない。NULL は示さない。
ALTER TABLE studios ADD COLUMN name_hint TEXT;
