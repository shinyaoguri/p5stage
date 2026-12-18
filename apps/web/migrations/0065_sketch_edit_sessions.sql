-- 編集の回の表 (#447 の段 1 / ADR 0156 決定 4)。
--
-- 区切り (#679 / ADR 0108 決定 1) は作品の顔 (`sketches.published_revision`) と見せてよい境
-- (`sealed_through`) を進めるだけで、どの版がどの回のものかは残らなかった。タイムラプスの素材
-- (段 2・3) と「この回は見せない」(段 4) はどちらも回で版をまとめるので、区切るたびに 1 行残す。
--
-- 回に属する版は、台帳 (`gist_revisions`) に載った時刻が (sealed_after, sealed_through] に入る版。
-- `sealed_through` と同じく時計ではなく台帳の時刻で切る (ADR 0108 の実装の注記)。
-- **台帳の行が片付けで消えても (ADR 0109・0133) この表は成り立つ** — 境と回の終わりの版を
-- 自分の列に持ち、台帳を引かずに回を並べられる。
CREATE TABLE sketch_edit_sessions (
  -- 作品は tombstone で残る (0015) ので、消すのは `deleteSketch` が同じ batch で行う。
  -- 行ごと消す経路 (E2E の種など) のために外部キーでも消す。
  sketch_id TEXT NOT NULL REFERENCES sketches (id) ON DELETE CASCADE,
  -- 作品の中の回の番号。1 から順に振る。
  seq INTEGER NOT NULL,
  -- 回の終わりの版 (区切りで作品の顔になった版)。
  revision TEXT NOT NULL,
  -- 前の回の境 (区切る前の `sketches.sealed_through`)。NULL なら最初から。
  sealed_after INTEGER,
  -- この回の境 (区切った後の `sketches.sealed_through`)。台帳に回の終わりの版が無かったときは
  -- 区切りが境を進めないので、sealed_after と同じか NULL になりうる (回は空)。
  sealed_through INTEGER,
  -- 回の最初の版が台帳へ載った時刻。区切った時点で台帳に残っていた版から取る。回の中の版が
  -- 無ければ NULL。
  first_revision_at INTEGER,
  -- 1 なら、この表ができる前に区切った版をまとめた回「これまでの版」(#447 の 2026-12-16 の決定)。
  legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0, 1)),
  PRIMARY KEY (sketch_id, seq)
) STRICT;

-- 既存の作品は、今までに区切った版を 1 つの回「これまでの版」にまとめる。データは消さない。
-- 作品の顔の無い作品 (一度も保存していない・最初の編集の回の途中・削除した) には回を作らない。
-- 回の途中の版 (境より後に載った版) は、次の区切りで 2 回目になる。
INSERT INTO sketch_edit_sessions
  (sketch_id, seq, revision, sealed_after, sealed_through, first_revision_at, legacy)
SELECT s.id, 1, s.published_revision, NULL, s.sealed_through,
       (SELECT MIN(r.created_at) FROM gist_revisions r
         WHERE r.gist_id = s.gist_id AND r.created_at <= s.sealed_through),
       1
  FROM sketches s
 WHERE s.published_revision IS NOT NULL;

-- 区切りで 1 行書く。区切りは作品の顔を進める UPDATE で、書く場所が 5 つある (`seal.ts` の 2 つ・
-- `gist-outbox.ts` の `completeSync`・`store.ts` の `setCurrentRevision` の `seal`・サンプルの種)。
-- どれも `seal-sql.ts` の式で顔を書くので、顔が別の版へ変わったことを 1 か所で拾う。顔を外す
-- 書き込み (削除の tombstone・E2E の種の入れ直し) は NULL にするだけなので当たらない。
-- 区切る版が無い区切り (冪等の空振り) は顔が変わらないので行を書かない。
CREATE TRIGGER sketches_edit_session_seal
AFTER UPDATE OF published_revision ON sketches
WHEN new.published_revision IS NOT NULL
 AND new.published_revision IS NOT old.published_revision
BEGIN
  INSERT INTO sketch_edit_sessions
    (sketch_id, seq, revision, sealed_after, sealed_through, first_revision_at)
  VALUES (
    new.id,
    COALESCE((SELECT MAX(e.seq) FROM sketch_edit_sessions e
               WHERE e.sketch_id = new.id), 0) + 1,
    new.published_revision,
    old.sealed_through,
    new.sealed_through,
    (SELECT MIN(r.created_at) FROM gist_revisions r
      WHERE r.gist_id = new.gist_id
        AND (old.sealed_through IS NULL OR r.created_at > old.sealed_through)
        AND r.created_at <= new.sealed_through)
  );
END;
