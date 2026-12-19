-- ADR 0151。保存の競合、投影の版、面の合わせ直しをそれぞれ別に判定する。
CREATE TABLE stages (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','unlisted')),
  scene TEXT NOT NULL CHECK (json_valid(scene)),
  revision INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  shape_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX stages_public ON stages(updated_at DESC, id) WHERE visibility = 'public';
CREATE INDEX stages_owner ON stages(owner_id, updated_at DESC);

-- 作品のアセットとはファイルの制限と配信先が違う。容量は同じ人に一度だけ計上する。
CREATE TABLE stage_models (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 20971520),
  PRIMARY KEY (owner_id, sha256)
) STRICT, WITHOUT ROWID;
