-- 1 人が 1 日に使った量 (#1283 / ADR 1283)。
--
-- 種類 (`kind`) ごとに今日の合計だけを持つ。日が変わると同じ行を数え直すので、行は利用者 1 人に
-- 種類の数 (`create` … 作った数、`upload` … 送ったバイト数) までしか増えず、片付けが要らない。
CREATE TABLE daily_usage (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  -- 1970-01-01 (UTC) からの日数。
  day INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind)
) WITHOUT ROWID;
