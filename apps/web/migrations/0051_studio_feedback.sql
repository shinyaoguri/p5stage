-- スタジオに出した行への感想と、感想の通報 (#535 / ADR 0120)。
--
-- studio_feedback: 感想 1 件 1 行。出した行 (studio_entries の (collection_id, sketch_id)) に付ける。
--   出した行への外部キーは張らない。取り下げても残り、出し直すと戻る。行が無い間は誰にも見せない
--   (読み出しは studio_entries と結んでから返す — `lib/studios/feedback-store.ts`)。
--   id               乱数の ID (スタジオと同じ 16 文字)。URL と reports.target_id に出る
--   studio_id        所属の確認とページの件数を、コレクションを経ずに引くため
--   body             プレーンテキスト 1〜1,000 文字 (前後の空白を落とし、改行は \n)。書き直しは無い
--   revision         書いた時点の sketches.current_revision。今の版と違えば過去版へのリンクを出す
--   moderation_hold  運営の処分。'pending' (通報がたまって仮に) も 'hidden' (運営が決めた) も、
--                    書いた本人以外に本文を見せない。NULL は処分していない
--   消すと行ごと消す (主催と書いた本人)。その感想への未処理の通報は同時に片付ける。
CREATE TABLE studio_feedback (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios (id),
  collection_id TEXT NOT NULL REFERENCES studio_collections (id),
  sketch_id TEXT NOT NULL REFERENCES sketches (id),
  author_id INTEGER NOT NULL REFERENCES users (id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  revision TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  moderation_hold TEXT CHECK (moderation_hold IN ('pending', 'hidden'))
) STRICT;

-- ダイアログは出した行の感想を古い順に読む。
CREATE INDEX studio_feedback_entry
  ON studio_feedback (collection_id, sketch_id, created_at);

-- スタジオのページは出した行ごとの件数をスタジオ単位で数える。
CREATE INDEX studio_feedback_studio ON studio_feedback (studio_id);

-- 管理画面の「非表示にしている感想」の一覧で引く。処分の付いた感想はごく一部なので部分索引にする。
CREATE INDEX studio_feedback_moderated ON studio_feedback (moderation_hold, created_at DESC)
  WHERE moderation_hold IS NOT NULL;

-- reports: 対象の種類に 'feedback' を足す。SQLite で CHECK を広げるには表を作り直す
-- (ADR 0085 決定 1 の予告どおり)。列・一意制約・部分索引は 0038 と同じで、行はそのまま移す。
CREATE TABLE reports_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK (target_type IN ('sketch', 'studio', 'feedback')),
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
