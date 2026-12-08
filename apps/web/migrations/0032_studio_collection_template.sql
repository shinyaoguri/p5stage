-- コレクションの雛形 (#276 / ADR 0060)。主催が配るお題の起点のコード。
--
-- 主催がコレクションに雛形の作品を指定すると、所属者に「この雛形から始める」(派生) を
-- 出し、主催はそこから派生した作品を系譜 (`sketches.forked_from_sketch_id`) で辿れる。
-- 雛形は 1 コレクションに 1 つ (任意)。主催のピック (参考例) とは別に持つ。
--
-- 作品の削除は tombstone (行は残る — 0015) なので、外部キーは削除で壊れない。雛形が凍結・
-- 削除されたら「始める」は出さず、系譜だけを残す (列は持ち続ける)。
--
-- 既存の行は NULL (雛形なし) になり、今と同じ挙動のまま。
ALTER TABLE studio_collections ADD COLUMN template_sketch_id TEXT
  REFERENCES sketches(id);
