-- 一覧からの保留を、作者の最新ではなく作品の顔で決める (#704 / ADR 0108)。
--
-- `listing_hold` (0037) は作者の最新の版の判定で、保存のたびに書き直す。作者への知らせ
-- (#551) が読む。一覧に出しているのは最後に区切りが付いた版 (作品の顔 — 0046) なので、
-- 一覧の条件はその版の判定を見る。
--
-- published_listing_hold: 作品の顔が一覧に載らない理由。区切り (`lib/sketches/seal.ts`) で
--   `listing_hold` を写す。値の意味は `listing_hold` と同じ。
--
-- 既存の行は今の判定を写す (これまで一覧が見ていた値と同じなので、一覧は変わらない)。
-- 編集の回の途中の作品も、次の区切りで揃う。
ALTER TABLE sketches ADD COLUMN published_listing_hold TEXT
  CHECK (published_listing_hold IN ('template', 'unchanged_fork'));

UPDATE sketches SET published_listing_hold = listing_hold
 WHERE listing_hold IS NOT NULL;
