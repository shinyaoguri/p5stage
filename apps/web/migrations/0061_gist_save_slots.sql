-- 利用者ごとの Gist への保存の記録 (#960 / ADR 0148)。
--
-- 作品の保存 (Gist の PATCH) を 1 回ごとに 1 行書き、直近 1 時間の行数で上限 (360 回/時) を判定する。
-- 作品・タブ・自動保存と手動保存の別を問わず、利用者 (`user_id`) で合算する。
-- 初回の作成 (Gist を作る保存) は数えない。
--
-- 1 時間より古い行は、同じ利用者の次の保存が消す。行は最大でも利用者ごとに上限の数だけ残る。
-- 全版を残す仕組み (#909・#911・#913) が入ったら、上限ごと外すか緩める (ADR 0148)。
CREATE TABLE gist_save_slots (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- 保存を受け付けた時刻 (Unix ミリ秒)。
  saved_at INTEGER NOT NULL
);

CREATE INDEX gist_save_slots_user_time ON gist_save_slots (user_id, saved_at);
