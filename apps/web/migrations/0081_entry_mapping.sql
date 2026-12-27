-- コレクションの作品ごとの映し方 (#1439 / ADR 1439)。どちらも NULL は決めていない。
--
-- mapping_id に外部キーは張らない。使えなくなったことを、選び直す主催に見せるため (ADR 1432 と同じ)。
-- fit は CAST_FIT_MODES (packages/shared) と合わせる。
ALTER TABLE studio_entries ADD COLUMN mapping_id TEXT;
ALTER TABLE studio_entries
  ADD COLUMN fit TEXT CHECK (fit IN ('contain', 'cover', 'stretch'));
