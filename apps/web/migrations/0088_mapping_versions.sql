-- マッピングを持ち主が前の状態に戻すための控え (#1535 / ADR 0119 決定 3・1535)。公開の履歴ではない。
--
-- 上書きで消える前の形を、間を空けて写す。`revision`・`saved_at` は、その形が保存された番号と時刻。
CREATE TABLE cast_mapping_versions (
  mapping_id TEXT NOT NULL REFERENCES cast_mappings(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  mapping TEXT NOT NULL CHECK (json_valid(mapping)),
  stage_version INTEGER NOT NULL,
  stage_shape_version INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  -- 控えに写した時刻。次に写すまでの間を数える。
  kept_at INTEGER NOT NULL,
  PRIMARY KEY (mapping_id, revision)
) STRICT, WITHOUT ROWID;
