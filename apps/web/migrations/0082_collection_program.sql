-- 今回映す作品 (#1112 / ADR 1112)。
--
-- program_chosen が 0 なら、コレクションの作品を全部映す。1 なら in_program が 1 の行だけで、
-- 1 つも無ければ何も映さない。後から出された行は 0 のままなので、選んだ後には加わらない。
ALTER TABLE studio_collections
  ADD COLUMN program_chosen INTEGER NOT NULL DEFAULT 0 CHECK (program_chosen IN (0, 1));
ALTER TABLE studio_entries
  ADD COLUMN in_program INTEGER NOT NULL DEFAULT 0 CHECK (in_program IN (0, 1));
