-- 編集の回を後から引っ込める (#1499 / ADR 0156 決定 3)。
--
-- 引っ込めた時刻。NULL なら見せる (既定)。戻すと NULL に戻る。引っ込めた回の版は、作者以外には
-- どこからも返さない (`lib/sketches/hidden-sessions.ts`)。作品の顔の版だけは、作品そのものなので
-- 引っ込めた回に入っていても見せる。
ALTER TABLE sketch_edit_sessions ADD COLUMN hidden_at INTEGER;

-- 閲覧のたびに「引っ込めた回があるか」を見る。ほとんどの作品には 1 つも無いので、ある分だけを引く。
CREATE INDEX sketch_edit_sessions_hidden
  ON sketch_edit_sessions (sketch_id, sealed_through)
  WHERE hidden_at IS NOT NULL;
