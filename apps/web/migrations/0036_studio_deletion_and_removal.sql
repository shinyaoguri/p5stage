-- スタジオの削除と、メンバーを外す操作 (#364 / ADR 0072)。
--
-- deleted_at: スタジオを消した時刻 (論理削除)。作品の削除 (`sketches.deleted_at`) にならい、
-- 行は残して見えなくする。消せるのは作成者 (`owner_id`) だけ。消したスタジオは、ページ・
-- 一覧・招待 URL・出し先の候補のどこからも「無い」と同じに扱う。コレクションと出された
-- 作品の記録 (`studio_collections` / `studio_entries`) も消さずに残し、スタジオと一緒に
-- 読めなくなる。戻す画面は今は作らない。
ALTER TABLE studios ADD COLUMN deleted_at INTEGER;

-- 主催がメンバーを名簿から外した記録。外した人の所属の行 (`studio_members`) は消し、
-- ここに 1 行残す。招待 URL や「参加する」からの参加は、ここに行がある間は断る。
-- 戻すのは主催の操作で、行を消してメンバーとして所属の行を足し直す。
--
-- 所属の行に「外した」列を足さないのは、所属を読む SQL (権限・名簿・出し先・系譜) の
-- すべてに「外していない」を書き足すことになり、1 か所の書き忘れで外した人が権限を
-- 持ち続けるため。外した人は所属者でなくなる、を表の形で守る。
--
-- 外した人がコレクションに出した作品 (`studio_entries`) はそのまま並ぶ。
CREATE TABLE studio_removed_members (
  studio_id TEXT NOT NULL REFERENCES studios(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  -- 外した主催。
  removed_by INTEGER NOT NULL REFERENCES users(id),
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (studio_id, user_id)
) STRICT;
