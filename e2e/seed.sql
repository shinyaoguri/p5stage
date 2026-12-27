-- E2E 用の作品 (Phase 2-4)。
--
-- 作品を作るには GitHub の認可が要り、E2E では踏めない。作品ページの表示・
-- 正規 URL への 302・キャッシュヘッダ・別オリジンでの実行は**作品が 1 件でも
-- 無いと確かめられない**ので、ここで直に置く。
--
-- 中身 (R2) は e2e/seed-content.json を同じキーで置く (e2e/seed-state.ts)。
-- テスト中に GitHub へ出ていかないよう、`revision_checked_at` は末尾の UPDATE で
-- 1 年先へ寄せる (再検証の間隔に入らない。投入した時刻では全件実行の長さに負ける — #360)。
--
-- リビジョンは**本物と同じ 16 進 40 桁**にしてある (偽 GitHub が返す形も同じ)。
-- 作品ページの `?rev=` は形で足切りするので、種だけ現実と違う形にしておくと
-- 「テストでは通るが本番では弾かれる」経路ができる (Phase 4-1)。
-- gist_id も同じ理由で**本物と同じ 16 進 32 桁**にしてある (取り込みの入口が
-- `isGistId` で足切りする — #81)。
--
-- 16 進にすると名前で読めなくなるので、どれがどの種かはここで引く。末尾の 1 桁だけが
-- 違い、頭はすべて `e2e1` + 0 の並び。同じ値を e2e/seed-state.ts (R2 のコピー) と
-- e2e/fake-github/viewer.ts (偽 GitHub 側の実物) も持つ。
--
--   …0001  公開                    …0006  他人 (フォークの相手)
--   …0002  限定公開                …0007  他人・限定公開
--   …0003  アセットを使う          …0008  他人・アセットを使う
--   …0004  台帳を持たない (埋め直し) …0009  作者が GitHub 側で壊した
--   …0005  凍結 (Gist が消えた)     …000a  どの作品からも引けない (孤児)

INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (424242, 'e2e-author', NULL, 0, 0);

-- この人の前のユーザー名 (#1497)。
INSERT OR REPLACE INTO user_former_logins (login, user_id, last_used_at)
VALUES ('e2e-former-author', 424242, 0);

-- 作品の種は**同じ行を書き換えて**入れ直す (`INSERT … ON CONFLICT(id) DO UPDATE` — #782)。
--
-- 検索の索引 (`sketch_search` — migrations/0012) は作品の rowid で作品と結ぶ。
-- `INSERT OR REPLACE` は行を新しい rowid で作り直し、しかも削除のトリガーを発火させない
-- (`recursive_triggers` は既定で OFF) ので、索引に古い行が残って同じ作品が 2 件引ける。
-- それを作成のトリガーの側で掃除していたのが、本番の作品の作成を全走査にしていた。
-- 作品の種は REPLACE で入れない (`e2e/test/seed-search.test.ts` が見る)。
--
-- UPSERT は REPLACE と違って、**書いていない列を既定に戻さない**。前回の実行で E2E が
-- 書き換えた状態 (区切り・処分・ライブ・削除など) が残らないよう、upsert の前に、既にある
-- 種の作品の列を既定へ戻す。題・公開範囲・時刻など既定の無い列は各 upsert が必ず書く。
-- `sketches` に列を足したら、ここにも足す (戻し忘れは `e2e/test/seed-search.test.ts` が
-- 「当て直すと当てた直後の状態へ戻る」で捕まえる)。種の作品を足したときも、ID をここへ足す。
UPDATE sketches
   SET description = '', gist_id = NULL, gist_environment = NULL,
       current_revision = NULL, revision_etag = NULL, revision_checked_at = NULL,
       revision_committed_at = NULL, gist_deleted_at = NULL, gist_public = NULL,
       forked_from_sketch_id = NULL, forked_from_revision = NULL,
       forked_from_digest = NULL, license = NULL, ai_involvement = NULL, remix_note = '',
       thumbnail_revision = NULL, thumbnail_layout = NULL, motion_thumbnail = NULL,
       delivery_blocked_at = NULL, delivery_blocked_revision = NULL,
       deleted_at = NULL, content_purged_at = NULL,
       listing_hold = NULL, moderation_hold = NULL, required_feature = NULL,
       published_revision = NULL, sealed_through = NULL,
       published_thumbnail_revision = NULL, published_thumbnail_layout = NULL,
       published_motion_thumbnail = NULL, published_listing_hold = NULL,
       live_since = NULL, studio_live_since = NULL, studio_live_auto = 0,
       live_reactions = 0,
       like_count = 0, view_count = 0
 WHERE id IN ('E2EPublicSketch0', 'E2EAssetSketch01', 'E2EBlockedAst001',
              'E2EUnlistedSkt01', 'E2EUnsavedSkt001', 'E2EFrozenSketch0',
              'E2EBackfillSkt01', 'E2EForeignSkt001', 'E2EForeignUnl001',
              'E2EForeignAst001', 'E2EKinDerived001', 'E2EKinDerived002',
              'E2EKinSameTag001', 'E2ENeedsBeta0001', 'E2EOldHistory001')
    OR id GLOB 'E2ECrowd[0-9]*'
    OR id GLOB 'E2ERelay*'
    OR id GLOB 'E2ESub[0-9]*';

-- 編集の回 (#447 / ADR 0156)。末尾の区切りで種の作品ごとに 1 回ずつ書き直されるので
-- (顔の列のトリガー — migration 0065)、前回の実行で E2E が足した分ごと消しておく。
DELETE FROM sketch_edit_sessions
 WHERE sketch_id IN ('E2EPublicSketch0', 'E2EAssetSketch01', 'E2EBlockedAst001',
                     'E2EUnlistedSkt01', 'E2EUnsavedSkt001', 'E2EFrozenSketch0',
                     'E2EBackfillSkt01', 'E2EForeignSkt001', 'E2EForeignUnl001',
                     'E2EForeignAst001', 'E2EKinDerived001', 'E2EKinDerived002',
                     'E2EKinSameTag001', 'E2ENeedsBeta0001', 'E2EOldHistory001')
    OR sketch_id GLOB 'E2ECrowd[0-9]*'
    OR sketch_id GLOB 'E2ERelay*';

-- 編集の回ごとの静止画 (#1040)。回と時刻の境で結ぶので、回を消すなら静止画も消す。R2 の画像は
-- 表から辿れなくなるだけで、E2E は読まない。
DELETE FROM sketch_stills
 WHERE sketch_id IN ('E2EPublicSketch0', 'E2EAssetSketch01', 'E2EBlockedAst001',
                     'E2EUnlistedSkt01', 'E2EUnsavedSkt001', 'E2EFrozenSketch0',
                     'E2EBackfillSkt01', 'E2EForeignSkt001', 'E2EForeignUnl001',
                     'E2EForeignAst001', 'E2EKinDerived001', 'E2EKinDerived002',
                     'E2EKinSameTag001', 'E2ENeedsBeta0001', 'E2EOldHistory001')
    OR sketch_id GLOB 'E2ECrowd[0-9]*'
    OR sketch_id GLOB 'E2ERelay*';

-- 公開。作品ページの本体を見るのはこちら。フィード (`/explore`) の新着一覧 (Phase 5) にも
-- この種が出る。時刻を今にしてあるのはそのため — 一覧は `updated_at DESC` で
-- 24 件に切るので、1970 年のままだと並列の spec が保存する作品に押し出されうる。
-- `thumbnail_revision` は新着カードのサムネイル (Phase 4-4 の仕組みを Phase 5 が使う)。
-- 実体は e2e/seed-state.ts が `thumbs/` へ同じキーで置く。
--
-- `thumbnail_layout` は撮ったときの見え方 (UI 刷新 U-3 / ADR 0040)。中身
-- (e2e/seed-content.json) は 200x200 の canvas を余白 0 の文書の左上に置くので、
-- 800x600 の文書で撮ったことにする。カードのホバー再生 (card-player.spec.ts) が、
-- この大きさで iframe を作って canvas を枠に収めることを見る。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at, thumbnail_revision, thumbnail_layout)
VALUES
  ('E2EPublicSketch0', 424242, 'e2e10000000000000000000000000001', 'E2E 公開スケッチ',
   'E2E のための作品です。', 'public',
   unixepoch() * 1000, unixepoch() * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL,
   'e2e1111111111111111111111111111111111111', '800,600,0,0,200,200')
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  thumbnail_revision = excluded.thumbnail_revision,
  thumbnail_layout = excluded.thumbnail_layout;

-- アセットを使う作品 (Phase 3-3)。中身は e2e/seed-content-assets.json、
-- 実体 (e2e/fixtures/dot.png) は R2 の p5stage-assets へ同じ sha256 で置く。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at)
VALUES
  ('E2EAssetSketch01', 424242, 'e2e10000000000000000000000000003', 'E2E アセットスケッチ',
   '', 'public',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at;

-- 台帳。配信は R2 だけで完結する (ADR 0014) ので配信テストには要らないが、
-- 回収 (3-5b) はこの表を起点に引くので、実体があるなら行も要る。
--
-- **所有は持たせない。** ADR 0003 が「公開済みリビジョンが参照する blob は原則
-- 削除しない」と言っているのは、まさにこの形 — 作った人が作品を残したままアセット
-- だけ手放した状態。参照台帳 (`blob_refs`) にもこの種は行を持たない (種は 3-5a より
-- 前と同じく R2 へ直に置くだけ) ので、**回収前のバックフィルが効かないと孤児と
-- 見なされて消える**。`asset-gc.spec.ts` がそれを見張る。
INSERT OR REPLACE INTO blobs (sha256, size, mime, created_at)
VALUES
  ('7c12c1f9323964065d6b659ec1fe67544707644bf1ce287b9b1c195250adfdfe',
   70, 'image/png', 0),
  -- 旧版だけが参照する実体 (Phase 4-1)。今の版から外れても、過去の版が使っている
  -- 限り回収されない — それが「リビジョン = コード + アセットの完全なスナップ
  -- ショット」(ADR 0003) の意味。
  ('7d7e41d5f4c76f3e3fd8d8c0793726ed5d7d0e40d91207d94a95fd28dd1b5c91',
   72, 'image/png', 0);
-- ローカルの D1 は実行をまたいで残るので、以前の種が入れた所有を落としておく。
DELETE FROM user_blobs
 WHERE sha256 IN (
   '7c12c1f9323964065d6b659ec1fe67544707644bf1ce287b9b1c195250adfdfe',
   '7d7e41d5f4c76f3e3fd8d8c0793726ed5d7d0e40d91207d94a95fd28dd1b5c91'
 );

-- 旧版が参照している実体は、**参照台帳に載っている状態**を種で作る (Phase 4-1)。
--
-- 上の赤い方 (今の版が使う実体) は「台帳に無いところからバックフィルが埋める」道を
-- `asset-gc.spec.ts` が見張っているので、あえて行を持たせていない。緑の方まで同じに
-- すると、**参照台帳のバックフィルが済んでいる環境** (カーソルが `done` のまま残る
-- ローカル) で回収に消され、過去の版のアセットが引けなくなる。守られていること自体は
-- 3-5b の担当なので、こちらは前提として置く。
INSERT OR REPLACE INTO blob_refs (gist_id, revision, sha256, created_at)
VALUES
  ('e2e10000000000000000000000000003', 'e2e0000000000000000000000000000000000000',
   '7d7e41d5f4c76f3e3fd8d8c0793726ed5d7d0e40d91207d94a95fd28dd1b5c91', 0);

-- 作者が GitHub 側で `assets.json` を壊した作品 (#70)。
--
-- 他の種と違って **`revision_checked_at` を 0 にしてある** — 再検証の間隔 (10 分) を
-- 最初から超えているので、作品ページを 1 度開けば裏で再検証が走る。偽 GitHub 側の
-- 同じ `gist_id` には所有者のいない実体を指すマニフェストが置いてあり (`viewer.ts` の
-- `BLOCKED_GIST_ID`)、`revision_etag` も合わないので必ず「変わった」として返る。
--
-- **持ち主はログインする人 (20250812)**。他の種は 424242 の持ち物だが、この作品は
-- エディタで開いて警告を読むところまで踏むので、ログインする人のものである必要がある。
-- 所有の照会先も作品の持ち主なので、ここがずれると検査そのものが別の話になる。
INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (20250812, 'e2e-user', NULL, 0, 0);

INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at,
   delivery_blocked_at, delivery_blocked_revision)
VALUES
  ('E2EBlockedAst001', 20250812, 'e2e10000000000000000000000000009', 'E2E 壊れたマニフェストの作品',
   '', 'public',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   0, NULL, NULL, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  delivery_blocked_at = excluded.delivery_blocked_at,
  delivery_blocked_revision = excluded.delivery_blocked_revision;

-- 配信中の版は**アセットを使わない**中身 (e2e/seed-state.ts が
-- seed-content.json を置く)。断られた版が載ってしまえば、ここが
-- seed-content-assets.json の中身に変わる。
INSERT OR REPLACE INTO gist_revisions (gist_id, revision, created_at)
VALUES
  ('e2e10000000000000000000000000009', 'e2e1111111111111111111111111111111111111', 0);

-- 限定公開。共有キャッシュに載らないこと・注意書き・noindex を見る。
-- 新着一覧には**出ない**ことも見る。時刻を今にするのは公開の種と同じ理由で、
-- こちらは「LIMIT の外に落ちたから出なかった」という偽陰性を防ぐため。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at)
VALUES
  ('E2EUnlistedSkt01', 424242, 'e2e10000000000000000000000000002', 'E2E 限定公開スケッチ',
   '', 'unlisted',
   unixepoch() * 1000, unixepoch() * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at;

-- タグ (Phase 5)。公開の種に 2 つ、限定公開の種にも同じタグを 1 つ付ける。
--
-- **限定公開にも付けるのが肝**で、タグ別一覧 (`/tags/e2e-tag`) に公開の種だけが
-- 出ることを確かめる材料になる (出ない理由がタグの有無ではなく公開範囲であること)。
-- 実行のたびに同じ状態から始めるため、先に落としてから入れる (ローカルの D1 は
-- 実行をまたいで残る。付け替えのテストが最後に置いた値もここで消える)。
DELETE FROM sketch_tags
 WHERE sketch_id IN ('E2EPublicSketch0', 'E2EUnlistedSkt01');
INSERT INTO sketch_tags (sketch_id, tag, position)
VALUES
  ('E2EPublicSketch0', 'e2e-tag', 0),
  ('E2EPublicSketch0', 'e2e-別のタグ', 1),
  ('E2EUnlistedSkt01', 'e2e-tag', 0),
  -- 限定公開の種にだけ付いたタグ。一覧のタグのチップの行 (UI 刷新 U-4) に
  -- 並ばないことを確かめる (押した先が空になり、限定公開の作品があることも漏らす)。
  ('E2EUnlistedSkt01', 'e2e-限定だけのタグ', 1);

-- 新着一覧 (Phase 5) に出ない側の残り 2 状態。開いても中身が出ない作品は
-- 一覧に見せない (`listPublicSketches`) — 未保存はまだ Gist へ書き出していない器、
-- 凍結は元の Gist が GitHub 側で消されたフラグ付き (`gist_deleted_at` — 要件 6 / ADR 0026)。
-- tombstone (`deleted_at`) とは別の状態。
-- どちらも公開 (visibility='public') にしてあるのが肝で、除外の理由が
-- 公開範囲ではないことを確かめる。
--
-- 凍結の種は以前 `E2ETombstoneSk01` という名前だった (#217 で改名)。手元の
-- `.wrangler/e2e` に前の行が残っていると、新しい名前の行が同じ gist_id を名乗って
-- `gist_id` の UNIQUE 制約で落ちるので、前の名前の行を先に片付ける。
DELETE FROM sketch_reactions WHERE sketch_id = 'E2ETombstoneSk01';
DELETE FROM sketch_daily_views WHERE sketch_id = 'E2ETombstoneSk01';
DELETE FROM sketch_tags WHERE sketch_id = 'E2ETombstoneSk01';
DELETE FROM studio_entries WHERE sketch_id = 'E2ETombstoneSk01';
DELETE FROM sketches WHERE id = 'E2ETombstoneSk01';

-- 台帳が最初の版から揃っているとは言えない頃に作った作品 (#914)。ログインする人のもので、まだ
-- Gist が無い。`revision-scrub.spec.ts` が保存して、台帳より古い版を Gist からたどる。
INSERT INTO sketches
  (id, owner_id, title, visibility, created_at, updated_at)
VALUES
  ('E2EOldHistory001', 20250812, 'E2E 古くからの作品', 'unlisted', 0, 0)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, title = excluded.title, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at;

INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at)
VALUES
  ('E2EUnsavedSkt001', 424242, NULL, 'E2E 未保存スケッチ', '', 'public',
   unixepoch() * 1000, unixepoch() * 1000, NULL, NULL, NULL, NULL),
  ('E2EFrozenSketch0', 424242, 'e2e10000000000000000000000000005', 'E2E 凍結スケッチ',
   '', 'public',
   unixepoch() * 1000, unixepoch() * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, unixepoch() * 1000)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at;

-- リビジョンの台帳 (Phase 4-1)。**中身 (R2) を置いた版だけ**を載せる — 履歴に並ぶ
-- 版は開けることが前提 (ADR 0016)。公開作品とアセット作品には旧版があり、
-- `?rev=` で当時のコードと当時のアセットを引ける。
-- 時刻は「1 日前に旧版、1 時間前に今の版」。固定値にすると 1970 年として出て、
-- 画面の確認や PR の証跡で**何を見ているのか読めなくなる**。
INSERT OR REPLACE INTO gist_revisions (gist_id, revision, created_at)
VALUES
  ('e2e10000000000000000000000000001', 'e2e0000000000000000000000000000000000000',
   (unixepoch() - 86400) * 1000),
  ('e2e10000000000000000000000000001', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000),
  ('e2e10000000000000000000000000003', 'e2e0000000000000000000000000000000000000',
   (unixepoch() - 86400) * 1000),
  ('e2e10000000000000000000000000003', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000),
  ('e2e10000000000000000000000000002', 'e2e0000000000000000000000000000000000000',
   (unixepoch() - 86400) * 1000),
  ('e2e10000000000000000000000000002', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000);

-- 4-1 以前の種が置いていた版 (`e2erev01`) を落とす。ローカルの D1 と R2 は実行を
-- またいで残り、**埋め直しが古いコピーを取り込んで履歴に混ざる**。形も本物と違うので
-- (16 進 40 桁ではない)、残っていると画面の確認が読みにくくなる。
DELETE FROM gist_revisions WHERE revision = 'e2erev01';

-- 4-1 より前に書き出された作品 (Phase 4-1)。**台帳をあえて持たせない。**
--
-- 履歴は Cron が R2 のコピーから埋め直す (`revision-backfill.ts`)。それが実際に効く
-- ことを確かめられるよう、種は「コピーはあるが台帳に無い」形をここで作る。
-- 他の作品と分けてあるのは、埋まる前は `?rev=` が 404 になり、**並行して走る
-- 他のテストを巻き込む**ため。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at)
VALUES
  ('E2EBackfillSkt01', 424242, 'e2e10000000000000000000000000004', 'E2E 埋め直しスケッチ',
   '', 'public',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at;

-- 台帳とカーソルを落として、実行のたびに同じ状態から始める
-- (ローカルの D1 は実行をまたいで残る)。
DELETE FROM gist_revisions WHERE gist_id = 'e2e10000000000000000000000000004';
DELETE FROM gc_state WHERE key = 'revisions_backfill_cursor';

-- フォークの相手 (Phase 4-3)。
--
-- **偽 GitHub 側にも実体がある**唯一の種にしてある (`fake-github/server.ts` が
-- 同じ `gist_id` で登録する)。他の種は GitHub 側に無いことを前提にしたテストが
-- あるので、フォークのためだけの作品を分けて置く。
--
-- 作者は他の種と同じ 424242 で、**ログインする利用者とは別人**。それが
-- 「自分の Gist は自分で fork できない」(#44) を踏まない条件になる。
--
-- 作品のライセンスはすべて CC BY 4.0 (ADR 0098)。サーバが作る作品と同じ値を入れておく。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at,
   forked_from_sketch_id, forked_from_revision, license)
VALUES
  ('E2EForeignSkt001', 424242, 'e2e10000000000000000000000000006', 'E2E 他人のスケッチ',
   'フォークされる側の作品です。', 'public',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL, NULL, NULL, 'CC-BY-4.0'),
  -- 限定公開の親。**系譜の表示で URL を漏らさない**ことを確かめる側 (ADR 0018)。
  ('E2EForeignUnl001', 424242, 'e2e10000000000000000000000000007',
   'E2E 他人の限定公開スケッチ', '', 'unlisted',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL, NULL, NULL, 'CC-BY-4.0'),
  -- アセットを使う親。**他人の blob が自分に計上されるか**を見る側 (ADR 0003)。
  -- 参照する実体は上で置いた dot.png で、所有は誰も持っていない状態から始まる。
  ('E2EForeignAst001', 424242, 'e2e10000000000000000000000000008',
   'E2E 他人のアセット作品', '', 'public',
   0, 0, 'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL, NULL, NULL, 'CC-BY-4.0')
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  forked_from_sketch_id = excluded.forked_from_sketch_id,
  forked_from_revision = excluded.forked_from_revision, license = excluded.license;

INSERT OR REPLACE INTO gist_revisions (gist_id, revision, created_at)
VALUES
  ('e2e10000000000000000000000000006', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000),
  ('e2e10000000000000000000000000007', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000),
  ('e2e10000000000000000000000000008', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 3600) * 1000);

-- 前回の実行の通報 (#451 / e2e/report.spec.ts) を落とす。管理画面の通報の一覧は
-- 未処理の通報を全部並べるので、残っていると前回の分が混ざる。処分 (`moderation_hold`) は
-- 作品の upsert の前の UPDATE が既定 (NULL) に戻している。
DELETE FROM reports;

-- 前回の実行で作られたフォーク (と、その作者の計上) を落として、毎回同じ状態から
-- 始める。**フォークは冪等ではない**ので、残しておくと実行のたびに積み上がる。
-- 派生の派生を先に落とす。子を
-- 指したまま残ると、子を消したところで外部キーに断られる。
DELETE FROM sketches
 WHERE forked_from_sketch_id IN
   (SELECT id FROM sketches
     WHERE forked_from_sketch_id IN
       ('E2EForeignSkt001', 'E2EForeignUnl001', 'E2EForeignAst001'));
DELETE FROM sketches
 WHERE forked_from_sketch_id IN
   ('E2EForeignSkt001', 'E2EForeignUnl001', 'E2EForeignAst001');

-- タグ付けのテスト (e2e/tags.spec.ts) が保存した作品も同じ理由で落とす。あちらは
-- **自分で付けたタグで一覧を引く**ので、前回の作品が残っていると同じ名前の
-- カードが 2 枚並び、掴めなくなる。タグの行を先に落とす (作品を参照している)。
DELETE FROM sketch_tags
 WHERE sketch_id IN (SELECT id FROM sketches WHERE title LIKE 'E2E タグ%');
DELETE FROM sketches WHERE title LIKE 'E2E タグ%';

-- 検索のテスト (e2e/search.spec.ts) が保存した作品も落とす。あちらは実行ごとに
-- 違う語を含む名前を付けるので取り違えは起きないが、**残すと検索の索引に
-- 積み上がる**。索引側の行は `sketches` を消せばトリガーが落とす
-- (migrations/0012) ので、ここで触るのは作品の表だけでよい。
DELETE FROM sketches WHERE title LIKE 'E2E 検索%';

-- ページ送り (UI 刷新 U-1 / #163) のための群れ。**1 ページ (24 件) を超える数**の
-- 公開作品を、ログインする利用者とも種の作者とも別の人に持たせる。
--
-- - 作者を分けるのは、その人のページ (`/@e2e-crowd`) の件数を実行ごとに
--   変えないため (並行する spec が作品を増やすのは別の人のページ)
-- - 時刻は他の種より**古く**して、新着の 1 ページ目 (フィード・検索) を見る既存の
--   テストから押し出さない。1 件ずつ 1 時間ずらして並びを決める。新着は同じ作者を
--   1 時間の区切りにつき 1 件に間引く (ADR 0068 / `LATEST_WINDOW_MS`) ので、
--   区切りより細かくずらすと群れがフィードで 1 件に畳まれ、1 ページを超えなくなる
-- - 題は既存の検索語 (「公開スケッチ」など) に当たらない語にする
INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (434343, 'e2e-crowd', NULL, 0, 0);

INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at, thumbnail_revision)
WITH RECURSIVE crowd(n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM crowd WHERE n < 30
)
SELECT
  'E2ECrowd' || printf('%08d', n), 434343,
  'e2ec' || printf('%028d', n), 'E2E 群れ ' || printf('%02d', n),
  '', 'public',
  (unixepoch() - 86400 - n * 3600) * 1000, (unixepoch() - 86400 - n * 3600) * 1000,
  'e2e1111111111111111111111111111111111111', '"e2e"',
  unixepoch() * 1000, NULL, NULL
FROM crowd WHERE true
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  thumbnail_revision = excluded.thumbnail_revision;

-- 群れの全員に同じタグを 1 つ付ける (UI 刷新 U-4)。30 件ぶん付いたタグは、並列の
-- spec がタグを付けても、タグのチップの行の先頭に必ず来る (`explore.spec.ts`)。
DELETE FROM sketch_tags WHERE sketch_id LIKE 'E2ECrowd%';
INSERT INTO sketch_tags (sketch_id, tag, position)
SELECT id, 'e2e-群れのタグ', 0 FROM sketches WHERE id LIKE 'E2ECrowd%';

-- 作品ページの関連作品 (UI 刷新 U-5) のための作品。公開の種 (`E2EPublicSketch0`) から
-- 見て「派生」と「同じタグ」の棚に出るものを、**種の作者とも群れの作者とも別の人**に
-- 持たせる (`/@e2e-author` と `/@e2e-crowd` の件数を変えない)。
--
-- - 公開の派生と限定公開の派生。派生の棚に前者だけが出ることを見る
-- - 公開の種と同じタグ (`e2e-別のタグ`) を持つ作品。同じタグの棚に出る
-- - 時刻は群れよりさらに古くして、新着の 1 ページ目を見る既存のテストから押し出さない
-- - 題は既存の検索語 (「公開スケッチ」「スケッチ」など) に当たらない語にする
INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (454545, 'e2e-kin', NULL, 0, 0);

INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at,
   forked_from_sketch_id, forked_from_revision)
VALUES
  ('E2EKinDerived001', 454545, 'e2eb0000000000000000000000000001',
   'E2E 関連の派生', '', 'public',
   (unixepoch() - 2 * 86400) * 1000, (unixepoch() - 2 * 86400) * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL,
   'E2EPublicSketch0', 'e2e1111111111111111111111111111111111111'),
  ('E2EKinDerived002', 454545, 'e2eb0000000000000000000000000002',
   'E2E 関連の限定派生', '', 'unlisted',
   (unixepoch() - 2 * 86400) * 1000, (unixepoch() - 2 * 86400) * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL,
   'E2EPublicSketch0', 'e2e1111111111111111111111111111111111111'),
  ('E2EKinSameTag001', 454545, 'e2eb0000000000000000000000000003',
   'E2E 関連の同じタグ', '', 'public',
   (unixepoch() - 2 * 86400 - 1) * 1000, (unixepoch() - 2 * 86400 - 1) * 1000,
   'e2e1111111111111111111111111111111111111', '"e2e"',
   unixepoch() * 1000, NULL, NULL, NULL)
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  forked_from_sketch_id = excluded.forked_from_sketch_id,
  forked_from_revision = excluded.forked_from_revision;

DELETE FROM sketch_tags WHERE sketch_id LIKE 'E2EKin%';
INSERT INTO sketch_tags (sketch_id, tag, position)
VALUES ('E2EKinSameTag001', 'e2e-別のタグ', 0);

-- トップの「派生が続いている作品」の棚 (#454 / ADR 0146)。**棚が出るちょうど下限**の 3 行を作る。
--
-- 3 人が作品を 1 つずつ持ち、互いの作品を派生し合う (どの作品も、ほかの 2 人から派生される)。
-- 1 番の作品だけは 4 人目も派生していて、狭い画面で並べる数 (2 件) を 1 つ超える。
--
-- - 作者を分けるのは、ほかの種の作者のページの件数を変えないため
-- - 派生は棚の期間 (30 日) の中。時刻は群れよりさらに古くして、新着の 1 ページ目を見る既存の
--   テストから押し出さない。元の作品ごとに 1 日ずらし、棚の並び (派生した作者の多い順、同数なら
--   最後に派生されたのが新しい順) を 1 → 2 → 3 に決める。行の中は番号の小さい人の派生が新しい
-- - 1 番の作品には、1 番目の人の限定公開の派生も付ける (棚に出ない側。作者自身の派生でもある)
-- - 題は既存の検索語に当たらない語にする
INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
VALUES (464641, 'e2e-relay-1', NULL, 0, 0),
       (464642, 'e2e-relay-2', NULL, 0, 0),
       (464643, 'e2e-relay-3', NULL, 0, 0),
       (464644, 'e2e-relay-4', NULL, 0, 0);

INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility,
   created_at, updated_at, current_revision, revision_etag,
   revision_checked_at, gist_deleted_at,
   forked_from_sketch_id, forked_from_revision)
WITH people(n) AS (VALUES (1), (2), (3), (4)),
-- 派生の派生 (系譜の木 — #1372)。上の 2 つは、1 番 → 2 の派生 → 3 の派生 → 1 の派生と 4 世代に
-- 続く。下の 2 つは限定公開の派生の先で、1 番の木には出さず、自分の木は自分から始まる。
nexts(id, owner, gist, title, days, origin) AS (VALUES
  ('E2ERelayNext0123', 3, 123, 'E2E 連なりの三代目', 2, 'E2ERelayDerive12'),
  ('E2ERelayNext1231', 1, 1231, 'E2E 連なりの四代目', 1, 'E2ERelayNext0123'),
  ('E2ERelayNext0114', 4, 114, 'E2E 連なりの見えない先', 2, 'E2ERelayDerive11'),
  ('E2ERelayNext1142', 2, 1142, 'E2E 連なりの見えない先の続き', 1, 'E2ERelayNext0114')
),
relay(id, owner, gist, title, visibility, days, origin) AS (
  SELECT 'E2ERelayOrigin0' || n, n, n, 'E2E 連なり ' || n, 'public', 10 + n, NULL
    FROM people WHERE n <= 3
  UNION ALL
  SELECT 'E2ERelayDerive' || o.n || d.n, d.n, o.n * 10 + d.n,
         'E2E 連なり ' || o.n || ' の続き ' || d.n,
         CASE WHEN o.n = d.n THEN 'unlisted' ELSE 'public' END,
         3 + o.n, 'E2ERelayOrigin0' || o.n
    FROM people o JOIN people d ON o.n = 1 OR (o.n <= 3 AND d.n <= 3 AND d.n <> o.n)
  UNION ALL
  SELECT id, owner, gist, title, 'public', days, origin FROM nexts
)
SELECT id, 464640 + owner, 'e2ed' || printf('%028d', gist), title, '', visibility,
       (unixepoch() - days * 86400 - owner) * 1000,
       (unixepoch() - days * 86400 - owner) * 1000,
       'e2e1111111111111111111111111111111111111', '"e2e"',
       unixepoch() * 1000, NULL,
       origin,
       CASE WHEN origin IS NULL THEN NULL
            ELSE 'e2e1111111111111111111111111111111111111' END
  FROM relay
 WHERE true
 ORDER BY origin IS NOT NULL, id
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision, revision_etag = excluded.revision_etag,
  revision_checked_at = excluded.revision_checked_at,
  gist_deleted_at = excluded.gist_deleted_at,
  forked_from_sketch_id = excluded.forked_from_sketch_id,
  forked_from_revision = excluded.forked_from_revision;

-- 派生した人が書いた「何を変えたか」(#1386)。最後は上限の 40 字。
UPDATE sketches
   SET remix_note = CASE id
         WHEN 'E2ERelayDerive12' THEN '線を増やして、色を青に'
         WHEN 'E2ERelayDerive13' THEN 'Added a grid'
         WHEN 'E2ERelayNext0123' THEN '曲線を点の集まりに置き換えた'
         ELSE '点を渦に並べ直し、マウスの速さで回る向きと色の濃さが少しずつ変わるようにしてみた'
       END
 WHERE id IN ('E2ERelayDerive12', 'E2ERelayDerive13', 'E2ERelayNext0123',
              'E2ERelayNext1231');

-- この版が知らない機能の印が付いた作品とステージ (#1237 / ADR 1214)。開かず、書き換えない。
-- 持ち主はログインする人。一覧の件数を変えないよう、どちらも限定公開にする。
INSERT INTO sketches
  (id, owner_id, gist_id, title, description, visibility, created_at, updated_at,
   current_revision, revision_checked_at, required_feature)
VALUES
  ('E2ENeedsBeta0001', 20250812, 'e2ee0000000000000000000000000001', 'E2E 先行機能の作品', '',
   'unlisted', 0, 0, 'e2e1111111111111111111111111111111111111',
   unixepoch() * 1000, 'e2eFutureFeature')
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, gist_id = excluded.gist_id, title = excluded.title,
  description = excluded.description, visibility = excluded.visibility,
  created_at = excluded.created_at, updated_at = excluded.updated_at,
  current_revision = excluded.current_revision,
  revision_checked_at = excluded.revision_checked_at,
  required_feature = excluded.required_feature;
INSERT OR REPLACE INTO stages
  (id, owner_id, name, visibility, scene, created_at, updated_at, required_feature)
VALUES
  ('e2ee0000-0000-4000-8000-000000000001', 20250812, 'E2E 先行機能のステージ', 'unlisted',
   '{"solids":[],"projectors":[],"seat":[0,0,0]}', 0, 0, 'e2eFutureFeature');

-- どの作品からも引けない Gist のコピー (#169 / ADR 0027)。**作品の行を置かない。**
--
-- 切り離し (ADR 0012、0026 で廃止) が残した形 — 台帳と R2 のコピーは
-- あるのに、どの作品の `gist_id` にも無い。回収 (`orphan-gists.ts`) に消されることを
-- `orphan-gist-gc.spec.ts` が見る。コピーは e2e/seed-state.ts が置く。
--
-- 印 (`orphan_gists`) を落として、実行のたびに「まだ気付いていない」から始める
-- (ローカルの D1 は実行をまたいで残る)。
INSERT OR REPLACE INTO gist_revisions (gist_id, revision, created_at)
VALUES
  ('e2e1000000000000000000000000000a', 'e2e1111111111111111111111111111111111111',
   (unixepoch() - 86400) * 1000);
DELETE FROM orphan_gists WHERE gist_id = 'e2e1000000000000000000000000000a';

-- 「いいねした作品」の一覧 (#201 / ADR 0033 の決定 6) のための、付けてあるいいね。
--
-- いいねは API から付けられるが、**API では作れない状態**が 3 つあるのでここで直に置く
-- (`e2e/likes.spec.ts`)。作品の種より後に置く (行が作品を参照している)。
--
-- 1. ログインする利用者 (20250812) が群れの 30 件に付けたいいね。1 ページ (24 件) を
--    超える数が要る。**時刻は群れの更新順と逆** (番号の大きい方を最近いいねした) に
--    して、一覧が作品の更新順ではなくいいねした順で並ぶことを見分けられるようにする。
--    固定の古い値にするのは、並行する spec が今の時刻で付けるいいねより必ず後ろへ
--    並べ、カーソルで「ここから先」を決まった中身で引けるようにするため
-- 2. 同じ利用者が、凍結した作品に付けてあるいいね。凍結した作品には新しく付けられない
--    (409) ので、「付けた後に凍結した」形は種でしか作れない。一覧には出ない
-- 3. **別の利用者** (群れの作者 434343) が付けたいいね。ログインできる偽利用者は
--    1 人だけなので、他人のいいねが自分の一覧に混ざらないことはこれで見る
INSERT OR REPLACE INTO sketch_reactions (sketch_id, user_id, kind, created_at)
WITH RECURSIVE crowd(n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM crowd WHERE n < 30
)
SELECT 'E2ECrowd' || printf('%08d', n), 20250812, 'like', 1000000 + n
FROM crowd;

INSERT OR REPLACE INTO sketch_reactions (sketch_id, user_id, kind, created_at)
VALUES
  ('E2EFrozenSketch0', 20250812, 'like', 2000000),
  ('E2EBackfillSkt01', 434343, 'like', 2000000);

-- 件数を行から数え直す (`reactions-store.ts` の RECOUNT と同じ式)。種の作品は
-- upsert の前に `like_count` を 0 へ戻してあり、前回の実行が残したいいねの行とも
-- ずれうるので、行に合わせる。
UPDATE sketches
   SET like_count = (SELECT COUNT(*) FROM sketch_reactions r
                      WHERE r.sketch_id = sketches.id AND r.kind = 'like');

-- 閲覧数 (#201 / ADR 0033 の決定 6)。**他人の作品に、既に数がある状態**を置く。
--
-- 閲覧数は作者にだけ見せる。ログインできる偽利用者は 1 人だけなので、「他人の作品に
-- 数があっても、自分には出ない・HTML にも API にも載らない」は種でしか作れない
-- (`e2e/views.spec.ts`)。数は HTML に偶然現れない値にして、載っていないことを
-- 文字列で確かめられるようにする。日付は Cron が集計し直さない古い日。
INSERT OR REPLACE INTO sketch_daily_views (sketch_id, day, views)
VALUES ('E2EPublicSketch0', '2026-01-01', 987654);

-- 合計を行から数え直す (`views-store.ts` の RECOUNT と同じ式)。理由は上の `like_count` と
-- 同じ — upsert の前に `view_count` を 0 へ戻してある。
UPDATE sketches
   SET view_count = (SELECT COALESCE(SUM(v.views), 0) FROM sketch_daily_views v
                      WHERE v.sketch_id = sketches.id);

-- 種は**テストの実行中に配信の再検証へ入らない**ようにしておく (#360)。
--
-- 再検証の間隔 (`REVALIDATE_AFTER_MS` — 10 分) を過ぎた作品を開くと、裏で GitHub に
-- 確かめ直しに行く。偽 GitHub は種の Gist の多くを持たないので 404 を 2 回受けて
-- **作品を凍結する** (一覧から外れる)。持っている Gist (他人の種) でも ETag が合わず
-- 版が進む。どちらも別の spec が作品ページを開いただけで起き、種を前提にしたテストを
-- 巻き込む。各行は `revision_checked_at` を投入した時刻にしているが、それだと全件実行が
-- 10 分を超えたところで穴が開く (実行時間は spec が増えるほど延びる) ので、ここで
-- 1 年先へ寄せる。後から足す種も、この 1 文で同じ扱いになる。
--
-- **わざと古くしてある種 (`revision_checked_at` が 0) は除く** — 作品ページを開いて
-- 再検証を踏ませるための種 (`E2EBlockedAst001` — #70)。除き方を変えるときは
-- `e2e/test/seed.test.ts` も合わせる (どの種が再検証に入るかをそこで確かめている)。
UPDATE sketches
   SET revision_checked_at = (unixepoch() + 365 * 86400) * 1000
 WHERE id LIKE 'E2E%'
   AND revision_checked_at <> 0;

-- 授業の人数のスタジオ (#578)。名簿を 40 人で確かめる (`e2e/studio-roster.spec.ts`)。
--
-- ログインできる偽利用者は 2 人だけなので、40 人の所属は種でしか作れない。主催は
-- ログインする人 (20250812 — 上で行を置いてある)。メンバーは 4400001〜4400040 の 40 人で、
-- 4 の倍数の人は名乗っていない・2 番は長い名前 (40 文字以内)・奇数の人はアバターが無い。
-- 参加した順 (`joined_at`) は番号の順。
--
-- 所属の行を先に消してから作り直す (`INSERT OR REPLACE` はスタジオの行を消して入れ直すので、
-- 所属の行が残っていると外部キーに当たる — 手元で E2E を繰り返したとき)。
DELETE FROM studio_members WHERE studio_id = 'E2ERosterClass01';

INSERT OR REPLACE INTO users (id, login, avatar_url, created_at, updated_at)
WITH RECURSIVE students(n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM students WHERE n < 40
)
SELECT 4400000 + n, 'e2e-student-' || printf('%02d', n),
       CASE WHEN n % 2 = 1 THEN NULL
            ELSE 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
       END,
       0, 0
FROM students;

INSERT OR REPLACE INTO studios
  (id, owner_id, title, description, invite_token, created_at, updated_at)
VALUES
  ('E2ERosterClass01', 20250812, 'E2E 40 人の授業', '', 'E2ERosterClassInvite0001', 0, 0);

INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name)
VALUES ('E2ERosterClass01', 20250812, 'host', 0, NULL);

INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name)
WITH RECURSIVE students(n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM students WHERE n < 40
)
SELECT 'E2ERosterClass01', 4400000 + n, 'member', 1000 + n,
       CASE WHEN n % 4 = 0 THEN NULL
            WHEN n = 2 THEN 'とても長い名前を名乗った学生 情報工学科 三年 二組 出席番号二番'
            ELSE '2026' || printf('%03d', n) || ' 学生 ' || n
       END
FROM students;

-- 提出状況の表 (#1333)。40 人 × 15 回で、回が進むほど出していない人が多い。
-- 種の作品は提出の数にだけ使うので、Gist の無い限定公開にする。
DELETE FROM studio_entries WHERE sketch_id LIKE 'E2ESub%';
DELETE FROM studio_collections WHERE studio_id = 'E2ESubmissions01';
DELETE FROM studio_members WHERE studio_id = 'E2ESubmissions01';

INSERT OR REPLACE INTO studios
  (id, owner_id, title, description, invite_token, created_at, updated_at)
VALUES
  ('E2ESubmissions01', 20250812, 'プログラミング演習', '', 'E2ESubmissionsInvite0001', 0, 0);

INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name)
VALUES ('E2ESubmissions01', 20250812, 'host', 0, NULL);

INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name)
SELECT 'E2ESubmissions01', user_id, role, joined_at, display_name
  FROM studio_members WHERE studio_id = 'E2ERosterClass01' AND role = 'member';

INSERT INTO studio_collections
  (id, studio_id, title, description, position, deadline_at, created_at, updated_at)
WITH RECURSIVE weeks(w) AS (SELECT 1 UNION ALL SELECT w + 1 FROM weeks WHERE w < 15)
SELECT 'E2ESubWeek' || printf('%06d', w), 'E2ESubmissions01',
       '第 ' || w || ' 回 ' || CASE w % 5
         WHEN 1 THEN '図形と座標' WHEN 2 THEN '色' WHEN 3 THEN '繰り返し'
         WHEN 4 THEN '動きと乱数' ELSE '関数にまとめる' END,
       '', w, 1807500000000 + w * 604800000, 0, 0
FROM weeks;

INSERT INTO sketches
  (id, owner_id, title, visibility, current_revision, created_at, updated_at)
WITH RECURSIVE weeks(w) AS (SELECT 1 UNION ALL SELECT w + 1 FROM weeks WHERE w < 15),
               students(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM students WHERE n < 40)
SELECT 'E2ESub' || printf('%05d', w) || printf('%05d', n), 4400000 + n, '課題 ' || w,
       'unlisted', printf('%040d', w * 100 + n), 0, 0
FROM weeks, students WHERE (n * 7 + w * 5) % 17 >= w - 1
ON CONFLICT(id) DO UPDATE SET
  owner_id = excluded.owner_id, title = excluded.title, visibility = excluded.visibility,
  current_revision = excluded.current_revision, created_at = excluded.created_at,
  updated_at = excluded.updated_at;

INSERT INTO studio_entries
  (collection_id, sketch_id, added_by, added_at, added_revision, kind)
SELECT 'E2ESubWeek0' || substr(id, 7, 5), id, owner_id,
       1807500000000 + CAST(substr(id, 7, 5) AS INTEGER) * 604800000
         + CASE WHEN (owner_id * 3 + CAST(substr(id, 7, 5) AS INTEGER)) % 11 = 0
                THEN 3600000 ELSE -86400000 END,
       current_revision, 'entry'
  FROM sketches WHERE id LIKE 'E2ESub%';

-- 種の作品はすべて区切り済み (作品の顔がある — #679 / ADR 0108)。migration 0046・0047 が
-- 既存の作品に当てる埋め戻しと同じ式。種はマイグレーションの後に入るので、ここで当て直す。
-- 種の後に E2E がエディタで保存した版は、台帳の時刻がこの境より新しいので区切りまで伏せる。
--
-- 台帳を持たない種 (リビジョン台帳の埋め直しを試す作品など) だけは境を遠い先に置く。
-- 埋め直しは R2 のコピーが上がった時刻で台帳へ載せ、種のコピーはこの SQL の後に上がる —
-- 今の時刻を境にすると、埋め直した昔の版が「区切りの後の版」として伏せられてしまう。
UPDATE sketches
   SET published_revision = current_revision,
       sealed_through = COALESCE(
         (SELECT MAX(r.created_at) FROM gist_revisions r
           WHERE r.gist_id = sketches.gist_id),
         253402300799000),
       published_thumbnail_revision = thumbnail_revision,
       published_thumbnail_layout = thumbnail_layout,
       published_motion_thumbnail = motion_thumbnail,
       published_listing_hold = listing_hold
 WHERE current_revision IS NOT NULL AND published_revision IS NULL;
