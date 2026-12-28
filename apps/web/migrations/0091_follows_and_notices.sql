-- フォローと、お知らせをどこまで見たか (#1558 / ADR 0444)。お知らせの行は持たず、読むときに求める。
CREATE TABLE follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  -- この人のライブを、お知らせで最後に見た時刻。始め直しをまとめるのに使う。
  live_seen_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE notice_seen (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  seen_at INTEGER NOT NULL
) STRICT;

-- メンバーに初めて見えるようになった時刻。準備中のまま一度も見せていないものと、この列より前から
-- 見えていたものは NULL で、どちらも知らせない。
ALTER TABLE studio_collections ADD COLUMN shown_at INTEGER;
