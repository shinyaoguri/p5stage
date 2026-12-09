-- 作品への AI の関与の度合い (#458 / ADR 0071)。作者の自己申告で、p5stage は検証しない。
--
-- 値は選べる 4 つだけを CHECK で縛る (`lib/sketches/ai-involvement.ts` の
-- `AI_INVOLVEMENTS` と同じ並び)。**NULL は「未申告」**で、この列より前の作品・派生・
-- 取り込みは NULL から始まる (決定 3)。列の DEFAULT は置かない — 置くと、既存の行まで
-- 作者が申告したことになる。
--
-- 書き換えても `updated_at` は進めない (ライセンスと同じ — 0027)。一覧の並びは
-- 「最後に中身へ手を入れた順」で、申告を選び直しただけで順番が動かないように。
ALTER TABLE sketches ADD COLUMN ai_involvement TEXT
  CHECK (ai_involvement IS NULL OR ai_involvement IN
    ('human', 'assisted', 'collaborative', 'mostly_ai'));
