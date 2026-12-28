-- 版に付ける作者のメモ (#1566 / ADR 1566)。
--
-- 台帳の版の行に付く。古い版の片付け (ADR 0133) と作品の削除で台帳の行が消えれば、メモも消える。
--   body        短い文字だけ。長さは `lib/sketches/note-text.ts` が見る
CREATE TABLE revision_notes (
  gist_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  body TEXT NOT NULL CHECK (body <> ''),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (gist_id, revision),
  FOREIGN KEY (gist_id, revision) REFERENCES gist_revisions (gist_id, revision) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
