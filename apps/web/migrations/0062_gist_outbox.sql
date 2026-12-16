-- 作者の Gist へまだ送っていない版の控え (#982 / ADR 0153)。
--
-- 版は p5stage が受け取った時点でコミットの SHA が決まり (ADR 0152)、Gist へは後からまとめて
-- push する。この 2 表は「どこまで届いたか」と「まだ届いていない版」を持つ。版の中身 (作品の
-- ファイル) はここに持たず、R2 のコピー (`gists/<gist_id>/<revision>.json`) から読む。
--
-- 保存の経路はまだここへ書かない (#982 の時点)。表を足すだけで、既存の行には触れない。

-- Gist ごとの同期の状態。1 つの Gist に 1 行。
CREATE TABLE gist_sync_state (
  gist_id TEXT PRIMARY KEY,
  -- 作品の作者。送るのは作者自身のトークンで、間隔も作者ごとに数える。
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Gist に届いていると確かめた最後の版。次に送る版の親になる。
  synced_revision TEXT NOT NULL,
  -- 送るのを止めた理由 (競合など — `gist-outbox.ts` の `SyncStop`)。NULL なら止めていない。
  stopped TEXT,
  -- 競合したときの Gist の先端。分からなければ NULL。
  stopped_tip TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

-- 作者の DO が、その人の送る Gist を引く。
CREATE INDEX gist_sync_state_user ON gist_sync_state (user_id);

-- まだ Gist に届いていない版。届いたら行を消す。
CREATE TABLE gist_outbox (
  gist_id TEXT NOT NULL REFERENCES gist_sync_state (gist_id) ON DELETE CASCADE,
  -- 版の ID = コミットの SHA。
  revision TEXT NOT NULL,
  -- 親の版。控えの中の 1 つ前の版か、`synced_revision`。
  parent TEXT NOT NULL,
  -- コミットに書いた作者の login。改名しても同じコミットを組み直せるよう、版ごとに持つ。
  author_login TEXT NOT NULL,
  -- 版ができた時刻 (Unix ミリ秒)。コミットには秒で書く。
  committed_at INTEGER NOT NULL,
  -- 間隔を待たずに送る版か (手動保存・提出・編集の終了)。
  urgent INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0, 1)),
  -- 作品のファイルのほかにツリーへ入れるもの (`LICENSE`・タイトルファイルと、中身を
  -- 送らずに残すファイル)。JSON (`OutboxExtras`)。
  extras TEXT NOT NULL,
  PRIMARY KEY (gist_id, revision)
) STRICT, WITHOUT ROWID;

-- 同じ親から 2 つの版を作らせない。2 つのタブが同時に保存しても片方だけが入り、履歴は
-- 枝分かれしない。親から子を引くのにも使う。
CREATE UNIQUE INDEX gist_outbox_parent ON gist_outbox (gist_id, parent);
