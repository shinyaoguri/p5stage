-- 配信中の作品に閲覧者がリアクションを送れるか (#206 / ADR 0039)。
--
-- **作品ごとの設定で、既定はオフ** (#206 の決めたこと (2))。意図せず反応が飛んでくる
-- 状態を作らない。作者がエディタのスイッチで一度オンにしたら、次に開いたときもオンの
-- まま (配信をまたいで覚える)。
--
-- 1 = 受け付ける、0 = 受け付けない。
--
-- - 書くのは作者本人の切り替え (`PUT /api/sketches/:id/live/reactions` →
--   `lib/live/presence-store.ts` の `setLiveReactions`) だけ。`updated_at` は動かさない
--   (一覧の並びは「最後に手を入れた順」で、切り替えただけで順番が動かないように)
-- - 読むのは同期チャネルの Durable Object。配信中のフラグ (`live_since`) を突き合わせる
--   ときの 1 行の読み取りで一緒に引く (読み取りは増えない)
-- - リアクションそのものはどこにも書かない (その場で配って消える — ADR 0039)
ALTER TABLE sketches ADD COLUMN live_reactions INTEGER NOT NULL DEFAULT 0
  CHECK (live_reactions IN (0, 1));
