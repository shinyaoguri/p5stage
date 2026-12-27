-- コレクションの中の作品の並び (#1417)。
--
-- 主催が並べ替えたときに 0 から振る。NULL は「並べ替えていない」で、番号のある行の後ろに、
-- 今までの並び (ピックが先、その後は出された古い順) で付く。並べ替えの後に出された作品も NULL。
-- 出し直しでは変えない。取り下げて出し直すと NULL に戻る (行が作り直されるため)。
ALTER TABLE studio_entries ADD COLUMN position INTEGER CHECK (position >= 0);
