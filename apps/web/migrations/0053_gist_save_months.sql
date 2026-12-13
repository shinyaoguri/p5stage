-- 片付けた版を保存した月の印 (#748 / ADR 0109 の実装時の注記)。
--
-- プロフィールの年表は、作品を「その後に版を保存した月」(手を入れた月) にも置く。材料は版の
-- 台帳 `gist_revisions` の時刻だが、台帳は作品ごとに最新 N 版と止めた版だけを持つ (ADR 0109 —
-- #700)。片付けで消える版の月を、消す前にここへ写す (`revision-retention.ts` の
-- `forgetRevisions`。同じ batch なので、台帳から消えたのに印が無い、は起きない)。
-- 年表は台帳とこの表の両方を「保存」として読む (`listTimelineSketchesByOwner`)。
--
-- month: 東京の暦の年月 (`YYYY-MM`)。1 Gist 1 か月に 1 行にまとめる鍵で、年表は読まない
--   (年表の月への振り分けは `activity.ts` が last_saved_at から行う)。
-- last_saved_at: その月に片付けた版のうち、最後に保存した時刻 (台帳の `created_at`、ミリ秒)。
--
-- 行の数は「Gist × 片付けた版のある月」で、版の数に比例しない。保存の経路では書かない
-- (ADR 0109 決定 2)。消すのは、作品の削除と、どの作品からも引けない Gist の回収 (ADR 0027) だけ。
--
-- 既存の行は写さない。台帳に残っている版は、片付けで消える直前に写る。この表ができる前の
-- 片付け (#755 のデプロイから) で既に消えた版の月は、D1 には残っていない。
CREATE TABLE gist_save_months (
  gist_id TEXT NOT NULL,
  month TEXT NOT NULL,
  last_saved_at INTEGER NOT NULL,
  PRIMARY KEY (gist_id, month)
) STRICT, WITHOUT ROWID;
