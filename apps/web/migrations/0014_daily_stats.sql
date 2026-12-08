-- 管理画面の日次スナップショット (#166 / ADR 0025)。
--
-- D1 が持つのは「今」の状態だけで、ユーザー数や容量の**推移**はどこにも残らない。
-- 日次の Cron (`src/worker.ts`) が 1 日 1 行ずつ主要な数字をここへ書く。
--
-- 列は数字の名前をそのまま持つ (key-value にしない)。表示が列を名指しで読むので、
-- 足すときは migration で列を足す。過去の行は NULL ではなく 0 で埋まる
-- (足した日より前には数えていない、という区別は要らない規模)。

CREATE TABLE daily_stats (
  -- JST の日付 (`YYYY-MM-DD`)。同じ日の再実行は上書きする。
  day TEXT PRIMARY KEY,
  users INTEGER NOT NULL,
  -- 直近 7 日に版が増えた作品の作者の数。
  active_authors_7d INTEGER NOT NULL,
  sketches INTEGER NOT NULL,
  -- p5stage が持つ版のコピーの数 (`gist_revisions`)。
  revisions INTEGER NOT NULL,
  -- アセットの実体の総量 (`blobs.size` の合計)。回収待ちを含む。
  blob_bytes INTEGER NOT NULL,
  -- そのうち回収待ち (`orphaned_at` が付いたもの)。
  orphan_bytes INTEGER NOT NULL,
  -- 実際に書いた時刻 (同じ日の上書きで進む)。
  recorded_at INTEGER NOT NULL
) STRICT;
