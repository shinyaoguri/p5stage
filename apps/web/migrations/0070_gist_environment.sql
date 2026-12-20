-- ADR 1148。既存の対応は本番とローカルだけで有効。Dev・Beta では明示した対応だけを使う。
ALTER TABLE sketches ADD COLUMN gist_environment TEXT
  CHECK (gist_environment IN ('production', 'dev', 'beta', 'local'));
