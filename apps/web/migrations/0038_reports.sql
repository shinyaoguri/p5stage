-- 作品の通報と、作品を消さずに一覧からだけ外す処分 (#451 / ADR 0085)。
--
-- reports: 通報 1 件 1 行。同じ人の同じ対象への通報は 1 件 (UNIQUE)。未処理の間に
-- もう一度送ると理由と言葉を上書きし、運営が片付けた後に送ると数え直す
-- (`lib/moderation/store.ts`)。
--   target_type  対象の種類。今は 'sketch' だけを受け付ける。'studio' は #529 で使う
--                (CHECK を広げるには表を作り直す必要があるので、先に入れておく)
--   reason       利用規約の禁止事項に沿った 6 つ (`lib/moderation/report.ts`)
--   note         添える言葉 (任意)。運営にだけ見せる
--   resolved_at  運営が外す・戻すを決めて片付けた時刻。NULL は未処理
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK (target_type IN ('sketch', 'studio')),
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

-- 管理画面の一覧 (未処理の通報を対象ごとに束ねる) と、閾値の数え上げで引く。
CREATE INDEX reports_open ON reports (target_type, target_id)
  WHERE resolved_at IS NULL;

-- moderation_hold: 運営の処分。NULL は外していない。
--   'pending'  別々のアカウントからの通報がたまり、運営が判断するまで一覧から仮に外している
--   'hidden'   運営が一覧から外すと決めた
-- `listing_hold` (ADR 0084) とは別の列。あちらは版が進むたびに書き直す判定で、こちらは
-- 運営の決定 (保存では動かない)。作品は消さず、本人と URL からは今までどおり見える。
ALTER TABLE sketches ADD COLUMN moderation_hold TEXT
  CHECK (moderation_hold IN ('pending', 'hidden'));

-- 管理画面の「外している作品」の一覧で引く。処分の付いた作品はごく一部なので部分索引にする。
CREATE INDEX sketches_moderated ON sketches (moderation_hold, updated_at DESC)
  WHERE moderation_hold IS NOT NULL;
