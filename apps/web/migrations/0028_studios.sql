-- クラスを「スタジオ」に改める (#282 / ADR 0043 の決定 1〜5・8・9)。
--
-- スタジオ = コレクションの並び + 招待 URL での参加 + 作品を出すこと + 締切。
-- 授業に限らず、ワークショップ・勉強会・イベントで作品を持ち寄る場として使う。
-- 作品の正本は出した人の Gist のまま (ADR 0002) で、ここが持つのは「どの作品を
-- どのスタジオのどのコレクションに出したか」という束ね方だけ。
--
-- **`sketches.visibility` には触らない。** スタジオの中でだけ見せるのは「スタジオページを
-- 所属者にしか出さない」ことで実現する (限定公開の作品が、スタジオの中でだけ一覧に並ぶ)。
-- 作品ページ・配信・サムネイルの公開範囲は従来どおり。
--
-- 誰が何を見られるかの判定は `lib/studios/access.ts` の純関数が持ち、SQL には
-- 「所属しているか」の絞り込みだけを置く。
--
-- 0018 の 4 つの表を作り直して行を移す。役割と種類の CHECK の値が変わり、SQLite は
-- CHECK を ALTER で変えられないため (決定 9)。読み替えは次のとおりで、移した後の
-- スタジオはクラスのときと同じ挙動になる。
--
-- - 役割: teacher → host、student → member
-- - 種類: example → pick、submission → entry
-- - 学期 (`term`) は列ごと外す (決定 4)。空でなければ、説明文の先頭に 1 行として寄せる
--   (説明が空なら学期だけを説明にする)
-- - 提出の列 (`submitted_*`) は、出す・置くの両方に使う言葉 (`added_*`) にする
--
-- 見える範囲と参加の仕方 (決定 6・7 の `visibility` / `join_policy` / `exposed`) は
-- 別の PR (#283) で足す。ここでは足さない。
--
-- 旧表は外部キーの向きに沿って子から消す (class_submissions → class_collections →
-- class_members → classes)。D1 は外部キーを常に検査するが、消す表を参照する行が
-- 残っていない順なので、`PRAGMA defer_foreign_keys` に頼らずに通る。新しい表も
-- 親 (studios) から順に作って詰める。

CREATE TABLE studios (
  -- URL に出る ID。作品と同じ理由 (数えさせない) で乱数にする。
  id TEXT PRIMARY KEY,
  -- 作った人。所属と権限の正本は studio_members の方で、ここは「誰のスタジオか」の記録。
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  -- プレーンテキスト。改行だけを保つ (ADR 0035 の決定 6)。時期や日付もここかタイトルに書く。
  description TEXT NOT NULL DEFAULT '',
  -- 招待 URL の鍵。知っている人はメンバーとして参加できる。
  -- 再発行で値を差し替えれば旧 URL は即座に効かなくなる (別表で履歴を持たない)。
  invite_token TEXT NOT NULL UNIQUE,
  -- 受付を閉じた時刻 (決定 8)。閉じたスタジオは読めるが、作品を出すことも取り下げる
  -- ことも、新しく参加することもできない。
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 「自分が作ったスタジオ」を引く。
CREATE INDEX studios_owner ON studios (owner_id, created_at DESC);

CREATE TABLE studio_members (
  studio_id TEXT NOT NULL REFERENCES studios(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  -- 作成者は host (主催) として入る。共同主催は後で host の行を足すだけで済むよう、
  -- 権限を studios.owner_id から引かずにここへ置く (#271 の土台)。
  role TEXT NOT NULL CHECK (role IN ('host', 'member')),
  joined_at INTEGER NOT NULL,
  -- 1 人 1 スタジオ 1 行。招待 URL を何度踏んでも行は増えない。
  PRIMARY KEY (studio_id, user_id)
) STRICT;

-- 「自分が所属するスタジオ」の一覧 (`/studios`)。PK は studio_id 先頭なので別に要る。
CREATE INDEX studio_members_user ON studio_members (user_id, joined_at DESC);

CREATE TABLE studio_collections (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- 主催が並べた順。回やお題の順に並べたい一方で、作った順と一致するとは限らない。
  position INTEGER NOT NULL,
  -- 締切。NULL は締切なし (主催のピックだけを置くコレクションなど)。
  -- 締切後も作品は受ける。締切後かどうかは出した時刻と比べて**読むたびに求める**ので、
  -- 締切を後から動かしても締切後の目印が正しく付け直される。
  deadline_at INTEGER,
  -- 準備中。1 の間は主催にしか見えない (メンバーには存在ごと出さない)。
  draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- スタジオページはコレクションを並び順で全部出す。
CREATE INDEX studio_collections_studio ON studio_collections (studio_id, position);

CREATE TABLE studio_entries (
  collection_id TEXT NOT NULL REFERENCES studio_collections(id),
  sketch_id TEXT NOT NULL REFERENCES sketches(id),
  -- 置いた人。メンバーが出した作品なら作品の作者と同じ。主催が他人の作品をピックとして
  -- 置いたときは主催になる (作品の作者は sketches.owner_id で分かる)。
  added_by INTEGER NOT NULL REFERENCES users(id),
  -- 最後に出した時刻。出し直しで上書きする。締切後かどうかは保存せず
  -- `added_at > studio_collections.deadline_at` で求める (締切ちょうどは間に合った扱い)。
  added_at INTEGER NOT NULL,
  -- 出した時点の `sketches.current_revision`。締切の後に Gist を書き換えられても、
  -- 「何を出したか」を過去版のページ (要件 3.2) で再現できるように持つ。
  -- 保存前の作品は出させない (版が無いと何を出したか言えない) ので NOT NULL。
  added_revision TEXT NOT NULL,
  -- pick = 主催が置いた作品 (主催のピック)、entry = メンバーが出した作品。
  kind TEXT NOT NULL CHECK (kind IN ('pick', 'entry')),
  -- 同じコレクションに同じ作品は 1 つ。出し直しは上書き。
  PRIMARY KEY (collection_id, sketch_id)
) STRICT;

-- 作品の側から「どこに出したか」を引く (取り下げ・作品の削除時の片付け)。
CREATE INDEX studio_entries_sketch ON studio_entries (sketch_id);

-- --- 既存の行を移す ----------------------------------------------------------

-- 学期を説明文の先頭に寄せる。`char(10)` は改行 (説明は改行を保つ — 上の列の説明)。
INSERT INTO studios
  (id, owner_id, title, description, invite_token, archived_at, created_at, updated_at)
SELECT
  id,
  owner_id,
  title,
  CASE
    WHEN term = '' THEN description
    WHEN description = '' THEN term
    ELSE term || char(10) || description
  END,
  invite_token,
  archived_at,
  created_at,
  updated_at
FROM classes;

INSERT INTO studio_members (studio_id, user_id, role, joined_at)
SELECT
  class_id,
  user_id,
  CASE role WHEN 'teacher' THEN 'host' WHEN 'student' THEN 'member' END,
  joined_at
FROM class_members;

INSERT INTO studio_collections
  (id, studio_id, title, description, position, deadline_at, draft, created_at, updated_at)
SELECT
  id, class_id, title, description, position, deadline_at, draft, created_at, updated_at
FROM class_collections;

INSERT INTO studio_entries
  (collection_id, sketch_id, added_by, added_at, added_revision, kind)
SELECT
  collection_id,
  sketch_id,
  submitted_by,
  submitted_at,
  submitted_revision,
  CASE kind WHEN 'example' THEN 'pick' WHEN 'submission' THEN 'entry' END
FROM class_submissions;

-- --- 旧表を消す (子から) -----------------------------------------------------

DROP TABLE class_submissions;
DROP TABLE class_collections;
DROP TABLE class_members;
DROP TABLE classes;
