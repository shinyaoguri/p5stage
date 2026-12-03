-- 作品への「いいね」(#201 / ADR 0033 の決定 1)。
--
-- 誰が押したかを行で持つ (取り消し・二重押しの防止・本人だけに見せる「いいねした作品」の
-- ために要る)。件数は `sketches.like_count` に**数え直して**持つ — 行の追加・削除と同じ
-- batch で `COUNT(*)` を書き戻すので、二重押しや取り消しの競合で件数がずれない。一覧で
-- 作品ごとに `COUNT(*)` を引かずに済む。
--
-- 種類は `kind` 列で持つ。最初は「いいね」1 種類 (決定 6)。絵文字のリアクションを足す
-- ときは CHECK を広げる migration だけで済む。
CREATE TABLE sketch_reactions (
  sketch_id TEXT NOT NULL REFERENCES sketches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('like')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sketch_id, user_id, kind)
) STRICT;

-- 「いいねした作品」を新しい順に引く (本人にだけ見せる一覧 — #201 の次の段)。
CREATE INDEX sketch_reactions_user ON sketch_reactions (user_id, created_at DESC);

ALTER TABLE sketches ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0;
