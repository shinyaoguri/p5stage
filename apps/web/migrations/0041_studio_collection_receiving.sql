-- コレクションの受付の開始と、締切で受付を止める選択 (#530 / ADR 0089)。
--
-- コンテストのように「この期間に出された作品だけを受け付ける」ための設定。用途ごとの型
-- (コンテストモード) にはせず、コレクションの設定として持つ (ADR 0043)。
--
-- - opens_at: 受付の開始 (エポックミリ秒)。それまではメンバーが出せない。NULL は指定なし
-- - close_at_deadline: 1 なら締切の後はメンバーが出す・出し直す・取り下げるのを断る。
--   0 (既定) は今の柔らかい締切 (過ぎても出せて、締切後の印が付く — ADR 0035 の決定 4)
--
-- 開始が締切より前であること・締切が無いのに止めないことは入力の検査 (input.ts) が守る。
-- 既存の行は開始なし・止めないになり、今と同じ挙動のまま。
ALTER TABLE studio_collections ADD COLUMN opens_at INTEGER;
ALTER TABLE studio_collections ADD COLUMN close_at_deadline INTEGER NOT NULL DEFAULT 0
  CHECK (close_at_deadline IN (0, 1));
