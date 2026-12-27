-- ADR 0151 の追記 (#1349)。Cast で合わせたマッピング。設定した人が持ち、1 つのステージに紐づく。
-- 作品は指さない。`stage_version`・`stage_shape_version` は、合わせたときのステージの版。
CREATE TABLE cast_mappings (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
  stage_version INTEGER NOT NULL,
  stage_shape_version INTEGER NOT NULL,
  name TEXT NOT NULL,
  mapping TEXT NOT NULL CHECK (json_valid(mapping)),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX cast_mappings_owner ON cast_mappings(owner_id, stage_id, updated_at DESC);
CREATE INDEX cast_mappings_stage ON cast_mappings(stage_id);
