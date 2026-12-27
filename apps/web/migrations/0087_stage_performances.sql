-- ステージのページの「いま上演中」(#1508 / ADR 1508)。上演する人が出すと選んだ間だけの行で、記録ではない。
--
-- `seen_at` は Cast の画面から最後に知らせが届いた時刻。途切れて数分たった行は、読む側が出さない。
-- `mapping_id` は消えたマッピングを指しうる (開く側が、見つからないときの形で映す)。
CREATE TABLE stage_performances (
  stage_id TEXT NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
  performer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sketch_id TEXT NOT NULL REFERENCES sketches(id) ON DELETE CASCADE,
  mapping_id TEXT,
  started_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  -- ステージの持ち主が、自分のステージのページから外した。
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  PRIMARY KEY (stage_id, performer_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX stage_performances_performer ON stage_performances(performer_id);
CREATE INDEX stage_performances_sketch ON stage_performances(sketch_id);
