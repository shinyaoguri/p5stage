-- ログイン中の人の操作の記録 (#1340 / ADR 0815 決定 3・4)。書くのも読むのもこの Worker だけで、
-- 本体は service binding (ResearchLog) で呼ぶ。追加だけで、stats_counts には触れない。
--
-- 利用者の ID を持つのは log_owners だけ。研究用の書き出しには log_owners と owner_id を含めない。
CREATE TABLE log_owners (
  user_id INTEGER PRIMARY KEY,
  owner_id TEXT NOT NULL UNIQUE,
  -- 1 = 記録する (既定)、0 = 本人が止めている
  recording INTEGER NOT NULL DEFAULT 1 CHECK (recording IN (0, 1)),
  -- 止める・全部消すたびに進む。訪問の世代と違えば、遅れて届いた操作を入れない
  generation INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE log_visits (
  visit_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES log_owners (owner_id),
  generation INTEGER NOT NULL,
  -- 始まった日 (JST の YYYY-MM-DD)。保持の期限もこれで数える
  day_jst TEXT NOT NULL,
  -- 操作を受け付ける期限 (UNIX ミリ秒)。過ぎたら日次の Cron が NULL にする
  open_until INTEGER
) STRICT, WITHOUT ROWID;

CREATE INDEX log_visits_owner ON log_visits (owner_id, visit_id);
CREATE INDEX log_visits_day ON log_visits (day_jst);
CREATE INDEX log_visits_open ON log_visits (open_until) WHERE open_until IS NOT NULL;

CREATE TABLE log_events (
  visit_id TEXT NOT NULL REFERENCES log_visits (visit_id),
  page_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  tab_id TEXT NOT NULL,
  log_version INTEGER NOT NULL,
  -- 訪問の始まりからの経過時間 (ミリ秒、100 刻み)
  at_ms INTEGER NOT NULL,
  kind TEXT NOT NULL,
  -- 決めた値だけの JSON (packages/shared/src/research-log.ts)
  detail TEXT NOT NULL,
  PRIMARY KEY (visit_id, page_id, seq)
) STRICT, WITHOUT ROWID;
