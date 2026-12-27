-- 上演の案内と、実際に映した作品 (#1451 / ADR 1451)。
--
-- show が NULL なら案内を出していない。形は lib/studios/show.ts。
-- shown は主催が「上演した」と書いたときに選んだ作品。行と一緒に消える。
ALTER TABLE studio_collections
  ADD COLUMN show TEXT CHECK (show IS NULL OR json_valid(show));
ALTER TABLE studio_entries
  ADD COLUMN shown INTEGER NOT NULL DEFAULT 0 CHECK (shown IN (0, 1));
