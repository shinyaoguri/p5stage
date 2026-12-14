-- 片付けた通報の回収 (#899 / ADR 0138)。
--
-- 日次の Cron が、片付けてから 90 日たった通報を消す (`lib/moderation/retention.ts`)。
-- 期限の来た行を片付けた時刻で引くための部分索引。未処理の通報 (resolved_at が NULL) は
-- `reports_open` が持つので、ここには入れない。
CREATE INDEX reports_resolved ON reports (resolved_at)
  WHERE resolved_at IS NOT NULL;
