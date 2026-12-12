-- スタジオの通報と運営の処分 (#529 / ADR 0085 の追記)。
--
-- 通報は作品と同じ表 `reports` に `target_type = 'studio'` で書く (0038 で CHECK に
-- 入れてあるので、表は作り直さない)。ここで足すのは処分の列だけ。
--
-- moderation_hold: 運営の処分。NULL は処分していない。
--   'pending'  別々のアカウントからの通報がたまり、運営が判断するまで一覧から仮に外している。
--              効くのは一覧から外すことだけ (説明文も参加もそのまま)。授業のスタジオで少数の
--              所属者が通報を重ねても、主催の案内が消えないようにするため
--   'hidden'   運営が制限すると決めた。一覧から外し、スタジオとコレクションの説明文を誰に
--              対しても伏せ (主催の編集画面では原文を見られる)、新しい参加 (招待 URL と
--              「参加する」) を止める。作品と所属は残す
-- 作品の `sketches.moderation_hold` と同じ値の組。
ALTER TABLE studios ADD COLUMN moderation_hold TEXT
  CHECK (moderation_hold IN ('pending', 'hidden'));

-- 管理画面の「制限しているスタジオ」の一覧で引く。処分の付いたスタジオはごく一部なので
-- 部分索引にする。
CREATE INDEX studios_moderated ON studios (moderation_hold, updated_at DESC)
  WHERE moderation_hold IS NOT NULL;
