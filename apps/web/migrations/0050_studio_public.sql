-- スタジオの見える範囲に `public` を足す (#455 / ADR 0115)。
--
-- `public` は `unlisted` に「一覧・トップの棚・検索に載る」を足したもの。誰が見られるかは
-- `unlisted` と同じ (URL を知っていれば誰でも)。参加の仕方 (`join_policy`) は独立に選べ、
-- `open` を選べる条件を「`unlisted` のとき」から「`members` 以外のとき」に広げる。
--
-- SQLite は CHECK を ALTER で変えられないので、表を作り直して行を移す (0028 と同じ作法)。
-- 列・既定値・索引は 0049 までと同じで、変えるのは次の 2 つの CHECK だけ。
--
-- - visibility IN ('members', 'unlisted', 'public')
-- - join_policy = 'invite' OR visibility <> 'members'
--
-- studios は studio_members・studio_collections・studio_removed_members から参照されて
-- いる。親の表を消して作り直す間は外部キーの検査を commit まで遅らせる
-- (`PRAGMA defer_foreign_keys` — D1 がマイグレーションの中で表を作り直すときの手順)。
--
-- 手順は「行を控えの表へ写す → 親を消す → 同じ名前で作り直す → 控えから戻す」。
-- **作り直した `studios` へ行を INSERT するのは、親を消した後でなければならない。**
-- SQLite は遅らせた違反を数で持ち、親を消すと子の行の数だけ増え、同じ名前の表へ親の行を
-- 入れたときにだけ減る。新しい名前の表に先に詰めてから名前を付け替える手順 (RENAME) では
-- 数が減らず、commit で落ちる。名前を付け替えないので、子の表の外部キー (`studios` を
-- 名前で指す) も書き換わらない。
PRAGMA defer_foreign_keys = true;

CREATE TABLE studios_copy AS SELECT * FROM studios;

DROP TABLE studios;

CREATE TABLE studios (
  -- URL に出る ID。作品と同じ理由 (数えさせない) で乱数にする。
  id TEXT PRIMARY KEY,
  -- 作った人。所属と権限の正本は studio_members の方で、ここは「誰のスタジオか」の記録。
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  -- Markdown (ADR 0056)。
  description TEXT NOT NULL DEFAULT '',
  -- 招待 URL の鍵。再発行で値を差し替えれば旧 URL は即座に効かなくなる。
  invite_token TEXT NOT NULL UNIQUE,
  -- 受付を閉じた時刻 (ADR 0043 の決定 8)。
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- 見える範囲 (ADR 0043 の決定 6・ADR 0115)。
  -- - members (既定): 所属者だけ。他の人には 404
  -- - unlisted: URL を知る人なら誰でも (ログインしていなくても)
  -- - public: unlisted に加えて、スタジオの一覧・トップの棚・検索に載る
  visibility TEXT NOT NULL DEFAULT 'members'
    CHECK (visibility IN ('members', 'unlisted', 'public')),
  -- 参加の仕方 (ADR 0043 の決定 7)。`open` は `members` 以外のときだけ (members のページは
  -- 所属者にしか見えず、「参加する」を押せる人がいない)。
  join_policy TEXT NOT NULL DEFAULT 'invite'
    CHECK (join_policy IN ('invite', 'open')
      AND (join_policy = 'invite' OR visibility <> 'members')),
  -- 削除した時刻 (論理削除 — 0036)。
  deleted_at INTEGER,
  -- 主催がメンバーの作品の Gist をまとめて取得できるか (0039)。
  gist_clone INTEGER NOT NULL DEFAULT 0 CHECK (gist_clone IN (0, 1)),
  -- 名乗る名前の入力例 (0040)。
  name_hint TEXT,
  -- 運営の処分 (0049)。
  moderation_hold TEXT CHECK (moderation_hold IN ('pending', 'hidden'))
) STRICT;

INSERT INTO studios
  (id, owner_id, title, description, invite_token, archived_at, created_at,
   updated_at, visibility, join_policy, deleted_at, gist_clone, name_hint,
   moderation_hold)
SELECT
  id, owner_id, title, description, invite_token, archived_at, created_at,
  updated_at, visibility, join_policy, deleted_at, gist_clone, name_hint,
  moderation_hold
FROM studios_copy;

DROP TABLE studios_copy;

-- 「自分が作ったスタジオ」を引く (0028)。
CREATE INDEX studios_owner ON studios (owner_id, created_at DESC);

-- 管理画面の「制限しているスタジオ」(0049)。
CREATE INDEX studios_moderated ON studios (moderation_hold, updated_at DESC)
  WHERE moderation_hold IS NOT NULL;

-- スタジオの一覧・トップの棚・検索 (ADR 0115)。載るのは public で、削除も処分もしていない
-- スタジオだけ。ごく一部なので部分索引にする。並びの後ろ半分 (受付中の回の無いスタジオ) は
-- 作った順の新しい順に並べる。
CREATE INDEX studios_listed ON studios (created_at DESC)
  WHERE visibility = 'public' AND deleted_at IS NULL AND moderation_hold IS NULL;
