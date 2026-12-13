-- コレクションの「作業中を見せ合う」(#859 / ADR 0131 の段階 2)。
--
-- `studio_collections.share_work`: 1 なら、このコレクションに結び付いた作品 (出した作品・
-- 雛形から直に派生した作品 — ADR 0090 決定 2) を、作者がエディタで開いている間、作者が
-- 「ライブを始める」を選ばなくてもスタジオの所属者に見せる。既定は 0 (今と同じ挙動)。
-- 作者はその回だけ止められる (エディタの「共有」)。
--
-- `sketches.studio_live_auto`: スタジオの所属者にだけ見せるライブ (`studio_live_since` —
-- migration 0054) が、作者の選択ではなくこの設定で立っている回か。1 なら、見せる相手は
-- 見る人に見える「見せ合う」コレクションで結び付いた所属者だけ (作者が選んだ回は、
-- 段階 1 のとおり結び付いた所属者)。旗が立っていなければ意味を持たない。
--
-- - 書くのは DO (`lib/live/presence-store.ts` の `syncLiveSince`) と、旗を下ろす書き込み
--   (`updateSketch`・`markGistDeleted`・`deleteSketch` が 0 に戻す)
-- - `updated_at` は動かさない (`live_since` と同じ理由)
ALTER TABLE studio_collections ADD COLUMN share_work INTEGER NOT NULL DEFAULT 0
  CHECK (share_work IN (0, 1));

ALTER TABLE sketches ADD COLUMN studio_live_auto INTEGER NOT NULL DEFAULT 0
  CHECK (studio_live_auto IN (0, 1));
