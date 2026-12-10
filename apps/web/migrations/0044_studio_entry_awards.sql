-- 出された作品に主催が付ける受賞などの印と、結果の発表 (#533 / ADR 0093)。
--
-- award / award_rank: 主催が出された行 (kind = 'entry') に付ける印 (「最優秀賞」「入選」など、
-- 1〜20 文字の自由な文字列) と、その印の並び順 (1〜99、小さいほど先)。組で持ち、どちらかだけを
-- 入れることはできない。ピックは応募ではないので付けられない — 表の CHECK でも守る。
-- 出し直し (upsertEntry の ON CONFLICT) はこの 2 列に触れないので、版を上げても印は残る。
--
-- results_published_at: 結果を発表した時刻。NULL の間は、印は主催にしか見えない (並びも
-- 変えない)。発表は受付の終わりや「メンバーに見せる」とは別の操作で、締切では自動で入らない。
-- 複製では写さない (新しい回は未発表から始める)。
--
-- 既存の行はどれも NULL になり、今と同じ見え方のまま。
ALTER TABLE studio_entries ADD COLUMN award TEXT
  CHECK (award IS NULL OR (kind = 'entry' AND length(award) BETWEEN 1 AND 20));

ALTER TABLE studio_entries ADD COLUMN award_rank INTEGER
  CHECK ((award_rank IS NULL) = (award IS NULL)
    AND (award_rank IS NULL OR award_rank BETWEEN 1 AND 99));

ALTER TABLE studio_collections ADD COLUMN results_published_at INTEGER;
