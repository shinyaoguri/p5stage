-- 作品の閲覧数 (#201 / ADR 0033 の決定 4)。
--
-- 閲覧そのものは D1 に書かない (ADR 0025 の決定 3)。作品ページの beacon を受けた
-- Worker が Workers Analytics Engine に 1 点ずつ書き、**日次の Cron が前日までの分を
-- 作品ごとに数えてここへ集計する** (`lib/sketches/view-fold.ts`)。表示は D1 だけを読むので、
-- 閲覧数は最大 1 日遅れる。
--
-- Analytics Engine のデータは 3 か月で消える。推移を長く残すのはこの表の役目になる。
-- 行は「閲覧のあった作品 × 日」だけなので、作品数に比べて小さい。
CREATE TABLE sketch_daily_views (
  sketch_id TEXT NOT NULL REFERENCES sketches(id),
  -- JST の日付 (`YYYY-MM-DD`)。`daily_stats.day` と同じ切り方。
  day TEXT NOT NULL,
  -- その日の閲覧数。同じ日を集計し直したら**置き換える** (足さない) ので、Cron が同じ日を
  -- 2 回集計しても二重に数えない。
  views INTEGER NOT NULL,
  PRIMARY KEY (sketch_id, day)
) STRICT;

-- 作品ごとの合計。`like_count` と同じく、差分で足さずに上の行から**数え直して**持つ
-- キャッシュ列。作者にだけ見せる (決定 6) ので、共有キャッシュに載る HTML や、作品を
-- 返す API の応答には出さない — そのため `Sketch` の型と列の並び (`SKETCH_COLUMNS`) には
-- 足さず、作者だと確かめた経路 (`views-store.ts`) だけが名指しで読む。
ALTER TABLE sketches ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
