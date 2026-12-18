-- 版の台帳 (`gist_revisions`) と素材の参照台帳 (`blob_refs`) を行 ID なし (WITHOUT ROWID) に組み直す
-- (#1027 / ADR 0157 決定 2)。
--
-- 行 ID の表は、主キーの索引 (`sqlite_autoindex_*`) を表とは別の木に持ち、主キーの文字列
-- (`gist_id`・`revision`・`sha256`) を表と索引に重ねて持つ。行 ID なしにすると主キーの木が表そのものに
-- なり、その索引の木が無くなる。`npm run measure:d1` の計測で、台帳の容量は 10〜26% 減り、保存の
-- 書き込み行数は 27〜33% 減る (版の行 3 → 2、参照の行は 1 点につき 3 → 2)。
--
-- **列・主キー・索引・トリガーは今のまま。** 本体のコードは変えず、前の版の本体もこの形でそのまま動く
-- (ADR 0105 — マイグレーションが本体より先に当たっても困らない)。`blob_refs.created_at` はどこからも
-- 読まれていないが、前の版の本体が列を挙げて書くので残す。
--
-- 手順は SQLite の作り直しの作法どおり「新しい表へ写す → 古い表を消す → 名前を付け替える → 索引を
-- 作る」。2 表には外部キーが無く、どこからも外部キーで指されていない (0005・0007) ので、0050 のような
-- `PRAGMA defer_foreign_keys` は要らない。
--
-- **古い表を消すのは、2 表とも写し終えてから。** wrangler は 1 本のマイグレーションを 1 つの問い合わせで
-- 送るが、途中で失敗したときに丸ごと戻るかは D1 の文書に書かれていない。この順なら、どこで止まっても
-- 行は古い表か `*_next` のどちらかに必ず残る (`*_next` だけが残ったら、名前を付け替えて索引とトリガーを
-- 作れば済む)。D1 は問い合わせを 1 つずつ流すので、途中に保存や区切りが割り込むことは無い。
-- 1 つの問い合わせは 30 秒で打ち切られるので、本番の 2 表の行の数から時間を見積もってから入れる
-- (手元の D1 で 2 表あわせて 40 万行が 1 秒弱 — #1027 の PR)。
--
-- **2 表を名前で挙げるトリガーは先に落とし、最後に同じ定義で作り直す。** 古い表を消した後の付け替え
-- (RENAME) は、スキーマ全体を読み直して、無い表を指すトリガーがあると失敗する。今は 0065 の
-- `sketches_edit_session_seal` (区切りで `gist_revisions` を読む) だけが当たる。
--
-- 写す間は 2 表が二重になる (`measure:d1` の計測でファイルが 17〜24% 増えて止まった)。古い表のページは
-- 空きページとして残り、その後の書き込みが使い直す。書き込みは 2 表の行の数だけ写し、同じ数だけ索引を作る。
--
-- 切り戻し (行 ID の表へ戻す) の SQL は `apps/web/test/ledger-without-rowid.test.ts` の
-- `ROLLBACK_SQL` (テストで確かめてある)。

DROP TRIGGER sketches_edit_session_seal;

CREATE TABLE gist_revisions_next (
  gist_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  refs_revision TEXT,
  PRIMARY KEY (gist_id, revision)
) STRICT, WITHOUT ROWID;

INSERT INTO gist_revisions_next (gist_id, revision, created_at, refs_revision)
SELECT gist_id, revision, created_at, refs_revision FROM gist_revisions;

CREATE TABLE blob_refs_next (
  gist_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (gist_id, revision, sha256)
) STRICT, WITHOUT ROWID;

INSERT INTO blob_refs_next (gist_id, revision, sha256, created_at)
SELECT gist_id, revision, sha256, created_at FROM blob_refs;

DROP TABLE gist_revisions;

ALTER TABLE gist_revisions_next RENAME TO gist_revisions;

-- 版の一覧と古い版の片付けの並び (0057)。
CREATE INDEX gist_revisions_order
  ON gist_revisions (gist_id, created_at DESC, revision DESC);

DROP TABLE blob_refs;

ALTER TABLE blob_refs_next RENAME TO blob_refs;

-- 素材の側から参照を引く (回収の判断 — 0005)。
CREATE INDEX blob_refs_by_blob ON blob_refs (sha256);

-- 0065 と同じ定義 (区切りで編集の回を 1 行書く)。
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
