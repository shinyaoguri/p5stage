-- 研究用の統計の月次の累計 (#824 / ADR 0126 決定 5・6)。
--
-- 1 行は「月 (JST) × 計測定義の版 × 計測 × 1 軸の区分 → 件数」。区分は 1 軸だけで、
-- 組み合わせの区分は持たない。識別子・URL・時刻 (月より細かいもの) は持たない。
-- 書くのは受け口の Durable Object (StatsTally) のアラームで、累計そのものを上書きする
-- (小さい累計では上書きしない — src/tally-store.ts の FLUSH_SQL)。
CREATE TABLE stats_counts (
  month_jst TEXT NOT NULL,
  metric_version INTEGER NOT NULL,
  metric TEXT NOT NULL,
  dimension TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (month_jst, metric_version, metric, dimension, bucket)
) STRICT;
