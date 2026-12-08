-- 作品の外向きのライセンス (#289 / ADR 0044 の決定 2〜5)。
--
-- 値は SPDX の識別子で、選べる 5 つだけを CHECK で縛る (`lib/sketches/license.ts` の
-- `LICENSES` と同じ並び)。作者が Gist を直接いじっても、ここに不正な値は入らない
-- (D1 が正本で、Gist の `LICENSE` はコピー — 決定 3)。
--
-- - `license` は作品のライセンス。**NULL は「未指定」**で、この列より前に保存された
--   作品は NULL のまま残す (決定 5)。作者が選んでいない作品に、外向きのライセンスを
--   後から付けることはできない。新しく作る作品には既定 (CC BY-SA 4.0) を入れるが、
--   それはコードの側 (`parseSketchInput`) が決める。列の DEFAULT にすると、既存の行まで
--   既定のライセンスを付けたことになる
-- - `forked_from_license` は**派生した時点で親が持っていたライセンス**。派生の縛り
--   (決定 4) の根拠と、`LICENSE` に「元のライセンス」を書くために持つ。親が後から
--   変えても子の値は動かさない (子が受け取った許しは後から取り消せない)。親が未指定の
--   ままだった子だけは、親の作者が選んだ後に子の作者がライセンスを変えるとき、
--   親の今の値で書き換える (`licenseOptions`)
-- - 「変えられるか」は列で持たない。親の所有・`forked_from_license`・親の今の値から
--   純関数 (`licenseOptions`) で毎回求める。列に持つと、親の作者が選んだ時点で子の行を
--   すべて書き換えに行くことになり、書き忘れが食い違いとして残る
-- - 書き換えても `updated_at` は進めない (`live_reactions` と同じ — 0023)。一覧の並びは
--   「最後に中身へ手を入れた順」で、ライセンスを選び直しただけで順番が動かないように
ALTER TABLE sketches ADD COLUMN license TEXT
  CHECK (license IS NULL OR license IN
    ('CC-BY-SA-4.0', 'CC-BY-4.0', 'CC-BY-NC-SA-4.0', 'CC0-1.0', 'MIT'));

ALTER TABLE sketches ADD COLUMN forked_from_license TEXT
  CHECK (forked_from_license IS NULL OR forked_from_license IN
    ('CC-BY-SA-4.0', 'CC-BY-4.0', 'CC-BY-NC-SA-4.0', 'CC0-1.0', 'MIT'));
