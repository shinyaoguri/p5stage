-- 前の GitHub のユーザー名 (#1497 / ADR 0011 の追記)。
--
-- 名前を変えた人の `/@古い名前` を、今の名前へ移すためだけに使う。1 つの名前につき 1 行で、
-- 同じ名前だった人が何人かいれば、後に使っていた人を残す。今その名前を使っている人が users に
-- いる間は引かない (`lib/users/store.ts`)。
--   last_used_at  その名前で最後にログインした時刻 (変わる前の users.updated_at)
CREATE TABLE user_former_logins (
  login TEXT PRIMARY KEY COLLATE NOCASE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  last_used_at INTEGER NOT NULL
) STRICT;
CREATE INDEX user_former_logins_user ON user_former_logins (user_id);
