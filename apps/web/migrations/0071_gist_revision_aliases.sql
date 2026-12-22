-- 付け直した版の、旧い版から新しい版への対応 (#1173 / ADR 0153 の追記)。
--
-- まだ Gist に届いていない版も、編集の回を終えれば作品の顔になり、URL が共有され、スタジオへ
-- 出される。Gist が外で編集されて競合を解消すると (#908 の 2026-12-20 の決定)、未同期の版は親が
-- 変わるので版の ID (コミットの SHA) も変わる。旧い ID を Gist から取ることはできないため、
-- p5stage のコピーが片付いた後も辿れるよう、付け直すときに 1 行ずつ残す。
--
-- 書くのは競合の解消 (#911) で、それまでは空。表を足すだけで、既存の行には触れない。
CREATE TABLE gist_revision_aliases (
  -- 作品の削除・孤児の回収では、同期の行と一緒に消える。
  gist_id TEXT NOT NULL REFERENCES gist_sync_state (gist_id) ON DELETE CASCADE,
  -- 旧い版。
  revision TEXT NOT NULL,
  -- 付け直した後の版。もう一度付け直せば、その版にも行ができる (辿って最後の版を引く)。
  replaced_by TEXT NOT NULL CHECK (replaced_by <> revision),
  PRIMARY KEY (gist_id, revision)
) STRICT, WITHOUT ROWID;
