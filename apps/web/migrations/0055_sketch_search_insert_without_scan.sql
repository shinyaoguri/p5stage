-- 作品の作成時に検索の索引 (`sketch_search` — 0012) を全走査しない (#782)。
--
-- 0012 の作成トリガーは、索引へ入れる前に `DELETE FROM sketch_search WHERE sketch_id = new.id`
-- で同じ作品の古い行を落としていた。`sketch_id` は UNINDEXED なので FTS5 はこれを
-- 全行の復元で解き (`SCAN sketch_search VIRTUAL TABLE INDEX 0:`)、作品が増えるほど作成が
-- 遅くなる (作品 5 万件で 1 件約 10 ms)。
--
-- 古い行が残りうるのは、作品を `INSERT OR REPLACE` で入れ直したときだけ (新しい rowid を採り、
-- 削除のトリガーは発火しない)。そうしていたのは E2E の種だけで、種は同じ行を書き換える
-- UPSERT に寄せた (e2e/seed.sql)。本体の作成 (`createSketch` / `createSketchFromGist`) は
-- 毎回新しい ID の素の INSERT、サンプル (scripts/samples) は前から UPSERT で、作品の行を
-- 作り直す経路はほかに無い。**作品を REPLACE で入れ直す経路を足さない** — 足すと索引に
-- 同じ作品が 2 行並ぶ。
DROP TRIGGER sketches_search_insert;

CREATE TRIGGER sketches_search_insert AFTER INSERT ON sketches BEGIN
  INSERT INTO sketch_search (rowid, sketch_id, title, description, tags)
  VALUES (new.rowid, new.id, new.title, new.description, '');
END;

-- どの作品の行にも当たらない索引の行を、この移行で 1 度だけ落とす。本番には作品を
-- 入れ直す経路が無かったので通常は 0 件。実行をまたいで残る手元の D1 の掃除を兼ねる
-- (全走査はここの 1 回きり)。
DELETE FROM sketch_search
 WHERE NOT EXISTS (SELECT 1 FROM sketches s
                    WHERE s.rowid = sketch_search.rowid
                      AND s.id = sketch_search.sketch_id);
