-- プロフィールの見出しに置く作品 (#493 / ADR 0073 決定 4)。
--
-- 作者が自分の作品を 1 つ選ぶ。出すかどうかは読むときに「誰でも開ける公開作品か」で決める
-- (`lib/users/headline.ts`) ので、限定公開・凍結・運営の処分になっても選んだことは残し、
-- 公開に戻れば元どおり出る。作品を消したら選んだことも消す (`deleteSketch` が tombstone と
-- 同じ batch で外す。行が消える場合に備えて外部キーでも外す)。
ALTER TABLE users ADD COLUMN headline_sketch_id TEXT REFERENCES sketches(id) ON DELETE SET NULL;
