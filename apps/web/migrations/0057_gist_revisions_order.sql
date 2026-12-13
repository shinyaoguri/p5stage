-- 版の台帳の並び (時刻の新しい順、同じ時刻は SHA の降順) をそのまま持つ索引に替える
-- (#799 / ADR 0133)。
--
-- 古い版の片付け (`revision-retention.ts`) は「新しい方から N 版の外に、止めた版でない行が
-- あるか」で候補を絞り、消す版を選ぶ。N + 1 番目の版を決める並びは台帳の時刻と SHA で、
-- 0007 の `gist_revisions_recent (gist_id, created_at DESC)` には SHA が無い。そのため
-- 作品ごとに表の行を引き、同じ時刻の中を一時表で並べ直していた (手元の計測で候補の絞り込みが
-- 約 15 倍遅い)。SHA まで持てば索引だけで読み止められる。
--
-- 0007 の索引は (gist_id, created_at DESC) の先頭が同じなので、そちらに乗っていた問い合わせ
-- (版の一覧 `listRevisions` など) はこの索引に乗り換える。新しい索引を作ってから古い索引を
-- 落とす (作る途中で失敗しても、古い索引が残る)。
CREATE INDEX gist_revisions_order
  ON gist_revisions (gist_id, created_at DESC, revision DESC);

DROP INDEX gist_revisions_recent;
