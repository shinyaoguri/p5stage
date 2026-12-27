-- 映して確かめた記録 (#1113 / ADR 1113)。NULL はまだ確かめていない。
--
-- 確かめた所 (模擬投影・出力) ごとに 1 つずつ、確かめたときの版と映し方を持つ。形は
-- lib/cast/rehearsals.ts。行と一緒に消えるので、取り下げてから出し直した作品には残らない。
ALTER TABLE studio_entries
  ADD COLUMN rehearsal TEXT CHECK (rehearsal IS NULL OR json_valid(rehearsal));
