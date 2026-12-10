-- コレクションに「公開作品だけを受け付ける」(#532 / ADR 0092)。
--
-- コンテストの「公開作品に限る」のための設定。1 ならメンバーは限定公開の作品を出せない
-- (出し直しも)。確かめるのは出すときで、出した後に作者が限定公開へ戻しても行は残す。
-- 主催のピックは縛らない。強制は出すときの INSERT の同じ文の中で作品の公開範囲を見て行う
-- (store.ts の upsertEntry)。
--
-- 既存の行は 0 (条件なし) になり、今と同じ挙動のまま。ライセンスを応募の条件にするかは
-- 決めていない (ADR 0044 の決定 6 はそのまま)。
ALTER TABLE studio_collections ADD COLUMN public_only INTEGER NOT NULL DEFAULT 0
  CHECK (public_only IN (0, 1));
