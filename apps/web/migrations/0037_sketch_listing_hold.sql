-- 中身が雛形・派生元のままの作品を一覧に載せない (#450 / ADR 0084)。
--
-- listing_hold: 今の版が一覧に載らない理由。NULL なら載せてよい (ほかの条件 —
-- `lib/sketches/listed.ts` — を満たせば)。版が進むたびに `setCurrentRevision` が
-- 版と同じ文で書き直すので、版と判定が食い違ったまま残らない。
--   'template'       新規作成の既定テンプレートのまま (空白・コメント・p5.js の版の違いは数えない)
--   'unchanged_fork' 派生した時点の中身から変えていない
-- 作品は消さず、本人と URL からは今までどおり見える (限定公開と同じ扱い)。
--
-- 既存の行は NULL (= 今までどおり載る) から始める。埋め戻すには R2 のコピーを全件
-- 読む必要があるので、ここでは行わない。
ALTER TABLE sketches ADD COLUMN listing_hold TEXT
  CHECK (listing_hold IN ('template', 'unchanged_fork'));

-- forked_from_digest: 派生したときの子の最初の版の中身の指紋 (`lib/sketches/fingerprint.ts`)。
-- 子の版が進むたびにこれと比べ、同じなら 'unchanged_fork' にする。派生でない作品と、
-- この列より前に派生した作品は NULL (比べない)。
ALTER TABLE sketches ADD COLUMN forked_from_digest TEXT;
