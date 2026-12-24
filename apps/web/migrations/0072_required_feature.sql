-- 中身を開くのに要る機能の名前 (#1237 / ADR 1214 の追記)。名前は `lib/release/stages.ts` の表のもの。
--
-- Beta と本番は同じ行を扱う。本番の版が知らない項目を持つ中身を本番で保存すると、その項目が落ちる。
-- 印の付いた作品とステージは、その機能を提供している版だけが開き、書き換える。NULL は印なし。
-- 列を足すだけで、既存の行と前の版の本体には影響しない (ADR 0158)。
ALTER TABLE sketches ADD COLUMN required_feature TEXT;
ALTER TABLE stages ADD COLUMN required_feature TEXT;
