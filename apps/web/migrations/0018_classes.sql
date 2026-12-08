-- 教育向けのクラス (#207 の最小形)。
--
-- クラス = コレクション (週・課題) の並び + 招待 URL での参加 + 作品の提出 + 締切。
-- 作品の正本は学生本人の Gist のまま (ADR 0002) で、ここが持つのは「どの作品を
-- どのクラスのどの課題に出したか」という束ね方だけ。
--
-- **`sketches.visibility` には触らない。** クラスの中でだけ見せるのは「クラスページを
-- 所属者にしか出さない」ことで実現する (限定公開の作品が、クラスの中でだけ一覧に並ぶ)。
-- 作品ページ・配信・サムネイルの公開範囲は従来どおり。
--
-- 誰が何を見られるかの判定は `lib/classes/access.ts` の純関数が持ち、SQL には
-- 「所属しているか」の絞り込みだけを置く。

CREATE TABLE classes (
  -- URL に出る ID。作品と同じ理由 (数えさせない) で乱数にする。
  id TEXT PRIMARY KEY,
  -- 作った人。所属と権限の正本は class_members の方で、ここは「誰のクラスか」の記録。
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- 学期。「2026 前期」「Spring 2027」など学校ごとに書き方が違うので自由記述にする。
  term TEXT NOT NULL DEFAULT '',
  -- 招待 URL の鍵。知っている人は学生として参加できる。
  -- 再発行で値を差し替えれば旧 URL は即座に効かなくなる (別表で履歴を持たない)。
  invite_token TEXT NOT NULL UNIQUE,
  -- 授業が終わって閉じた時刻。閉じたクラスは読めるが提出は受けない。
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 「自分が作ったクラス」を引く。
CREATE INDEX classes_owner ON classes (owner_id, created_at DESC);

CREATE TABLE class_members (
  class_id TEXT NOT NULL REFERENCES classes(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  -- 作成者は teacher として入る。共同教員は後で teacher の行を足すだけで済むよう、
  -- 権限を classes.owner_id から引かずにここへ置く。
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
  joined_at INTEGER NOT NULL,
  -- 1 人 1 クラス 1 行。招待 URL を何度踏んでも行は増えない。
  PRIMARY KEY (class_id, user_id)
) STRICT;

-- 「自分が所属するクラス」の一覧 (`/classes`)。PK は class_id 先頭なので別に要る。
CREATE INDEX class_members_user ON class_members (user_id, joined_at DESC);

CREATE TABLE class_collections (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL REFERENCES classes(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- 教員が並べた順。週の順に並べたい一方で、作った順と一致するとは限らない。
  position INTEGER NOT NULL,
  -- 締切。NULL は締切なし (例題だけを置くコレクションなど)。
  -- 締切後も提出は受ける。遅れたかどうかは提出時刻と比べて**読むたびに求める**ので、
  -- 締切を後から動かしても、遅れの判定が正しく付け直される。
  deadline_at INTEGER,
  -- 準備中。1 の間は教員にしか見えない (学生には存在ごと出さない)。
  draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- クラスページはコレクションを並び順で全部出す。
CREATE INDEX class_collections_class ON class_collections (class_id, position);

CREATE TABLE class_submissions (
  collection_id TEXT NOT NULL REFERENCES class_collections(id),
  sketch_id TEXT NOT NULL REFERENCES sketches(id),
  -- 置いた人。学生の提出なら作品の作者と同じ。教員が他人の作品を例として
  -- 置いたときは教員になる (作品の作者は sketches.owner_id で分かる)。
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  -- 最後に出した時刻。再提出で上書きする。Late は保存せず
  -- `submitted_at > class_collections.deadline_at` で求める (締切ちょうどは間に合った扱い)。
  submitted_at INTEGER NOT NULL,
  -- 出した時点の `sketches.current_revision`。締切の後に Gist を書き換えられても、
  -- 「何を出したか」を過去版のページ (要件 3.2) で再現できるように持つ。
  -- 保存前の作品は出させない (版が無いと何を出したか言えない) ので NOT NULL。
  submitted_revision TEXT NOT NULL,
  -- example = 教員が置いた例、submission = 学生の提出。
  kind TEXT NOT NULL CHECK (kind IN ('example', 'submission')),
  -- 同じ課題に同じ作品は 1 つ。出し直しは上書き。
  PRIMARY KEY (collection_id, sketch_id)
) STRICT;

-- 作品の側から「どこに出したか」を引く (取り下げ・作品の削除時の片付け)。
CREATE INDEX class_submissions_sketch ON class_submissions (sketch_id);
