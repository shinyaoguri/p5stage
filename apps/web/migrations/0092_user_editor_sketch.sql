-- エディタに当てる、本人のスケッチ (#491 / ADR 0491)。
--
-- 利用者が自分の作品を 1 つ選ぶ。その作品の `editor.css` と `editor.js` を、本人のエディタだけが読む。
-- 作品を消したら選んだことも消す (`deleteSketch` が tombstone と同じ batch で外す)。
ALTER TABLE users ADD COLUMN editor_sketch_id TEXT REFERENCES sketches(id) ON DELETE SET NULL;
