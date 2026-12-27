-- 個人のコレクションの通報と運営の処分 (#1540 / ADR 0085 の追記)。
--
-- moderation_hold: 運営の処分。値の組は作品・スタジオと同じ。
--   'pending'  別々の人の通報がたまり、運営が判断するまでプロフィールの一覧から仮に外している
--   'hidden'   運営が非表示にすると決めた。持ち主以外にはページも一覧も「無い」
ALTER TABLE user_collections ADD COLUMN moderation_hold TEXT
  CHECK (moderation_hold IN ('pending', 'hidden'));

CREATE INDEX user_collections_moderated ON user_collections (moderation_hold, updated_at DESC)
  WHERE moderation_hold IS NOT NULL;

-- reports: 対象の種類に 'collection' を足す。CHECK を広げるには表を作り直す (0051 と同じ手順)。
CREATE TABLE reports_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL
    CHECK (target_type IN ('sketch', 'studio', 'feedback', 'collection')),
  target_id TEXT NOT NULL,
  reporter_id INTEGER NOT NULL REFERENCES users (id),
  reason TEXT NOT NULL CHECK (
    reason IN ('phishing', 'spam', 'harassment', 'rights', 'inappropriate', 'other')
  ),
  note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE (target_type, target_id, reporter_id)
);

INSERT INTO reports_new
  (id, target_type, target_id, reporter_id, reason, note, created_at, resolved_at)
SELECT id, target_type, target_id, reporter_id, reason, note, created_at, resolved_at
  FROM reports;

DROP TABLE reports;

ALTER TABLE reports_new RENAME TO reports;

CREATE INDEX reports_open ON reports (target_type, target_id)
  WHERE resolved_at IS NULL;

CREATE INDEX reports_resolved ON reports (resolved_at)
  WHERE resolved_at IS NOT NULL;
