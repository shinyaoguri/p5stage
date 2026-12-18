-- 編集の回ごとの静止画 (#447 の段 2 / #1040 / ADR 0156 決定 5)。
--
-- タイムラプスの素材。作者のエディタが保存の着地で撮った静止画を、作品の顔のサムネイル (ADR 0134)
-- とは別に残す。画像は R2 の `stills/<sketch_id>/<revision_at>-<revision>.jpg` にあり
-- (`lib/sketches/stills.ts`)、この表は置いてある 1 枚ごとに 1 行を持つ。
--
-- **回 (`sketch_edit_sessions`) とは時刻の境で結ぶ。** 回に属する版と同じく、`revision_at` が
-- (sealed_after, sealed_through] に入る静止画がその回のもの。最後の境より後なら編集中の回。
-- 撮った時点では回の行がまだ無い (区切りで書かれる) ので、回の番号は持たない。区切りの予約
-- (ADR 0153 の追記) で遅れて区切っても、その後に書いた版の静止画は次の回に入る。
--
-- 回ごとに 12 枚まで。超えたら受け取った要求が間引く (`stills-store.ts`)。
--
-- 台帳 (`gist_revisions`) を名前で挙げるトリガーは置かない。台帳の組み直し (ADR 0157 決定 2) が
-- 表を付け替えるとき、挙げているトリガーは落として作り直す必要がある。
CREATE TABLE sketch_stills (
  -- 作品は tombstone で残る (0015) ので、消すのは `deleteSketch` が同じ batch で行う。
  -- 行ごと消す経路 (E2E の種など) のために外部キーでも消す。
  sketch_id TEXT NOT NULL REFERENCES sketches (id) ON DELETE CASCADE,
  -- 撮った版が台帳に載った時刻 (`gist_revisions.created_at`)。時計ではない — 回の境
  -- (`sealed_through`) と同じ物差しで比べる。台帳の行が片付けで消えても、この列は残る。
  revision_at INTEGER NOT NULL,
  -- 撮った版。
  revision TEXT NOT NULL,
  -- 回の範囲 (sketch_id と revision_at の区間) を主キーの木だけで読む。同じ版を撮り直したら同じ行。
  PRIMARY KEY (sketch_id, revision_at, revision)
) STRICT, WITHOUT ROWID;
