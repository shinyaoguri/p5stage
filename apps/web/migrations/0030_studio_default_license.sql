-- スタジオの既定のライセンス (#291 / ADR 0044 の決定 6)。
--
-- 主催が参加者に勧めるライセンス。**勧めるだけで、作品のライセンスは変えない** — 作者が
-- 自分の作品の権利を決める原則 (決定 2) を崩さない。作品を出す欄で、作品のライセンスが
-- 既定と違えば知らせ、作者がその場で既定に変えられるようにする (変えずに出してもよい)。
--
-- NULL は「勧めない」。既存の行は NULL になり、今と同じ挙動のまま。値は作品の
-- ライセンス (0027) と同じ 5 つの SPDX の識別子だけを受ける。
ALTER TABLE studios ADD COLUMN default_license TEXT
  CHECK (default_license IS NULL OR default_license IN
    ('CC-BY-SA-4.0', 'CC-BY-4.0', 'CC-BY-NC-SA-4.0', 'CC0-1.0', 'MIT'));
