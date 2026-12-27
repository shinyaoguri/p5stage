-- ADR 1526。利用者が持つコレクション。スタジオのコレクション (`studio_collections`) とは表を分ける。
CREATE TABLE user_collections (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('public', 'unlisted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX user_collections_owner ON user_collections(owner_id, updated_at DESC);

CREATE TABLE user_collection_items (
  collection_id TEXT NOT NULL REFERENCES user_collections(id) ON DELETE CASCADE,
  sketch_id TEXT NOT NULL REFERENCES sketches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  -- 足した時の作品の顔。今は最新を見せるので読まない。版を固定できるようにするとき (ADR 0137) に使う。
  added_revision TEXT NOT NULL,
  PRIMARY KEY (collection_id, sketch_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX user_collection_items_sketch ON user_collection_items(sketch_id);
