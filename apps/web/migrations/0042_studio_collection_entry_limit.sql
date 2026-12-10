-- コレクションに 1 人が出せる作品の数の上限 (#531 / ADR 0091)。
--
-- コンテストの「1 人 1 作品 (または N 作品まで)」のための設定。NULL は無制限で、既存の行は
-- 今と同じ挙動のまま。数えるのはメンバーが出した作品 (kind = 'entry') を出した本人
-- (added_by) ごとで、主催のピックは数えない。出し直し (同じ作品の版を進める) も数えない。
--
-- 上限を後から下げても、超えている分は消さずに残し、新しく出すのだけを断る。上限の強制は
-- 出すときの INSERT の同じ文の中で数えて行う (store.ts の upsertEntry)。
ALTER TABLE studio_collections ADD COLUMN entry_limit INTEGER
  CHECK (entry_limit IS NULL OR entry_limit BETWEEN 1 AND 99);
